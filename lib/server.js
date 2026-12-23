const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { createClient } = require('@libsql/client');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const localDatabasePath = process.env.VERCEL
  ? path.join('/tmp', 'covoiturage.sqlite')
  : path.join(__dirname, '..', 'data', 'covoiturage.sqlite');
const tursoDatabaseUrl = process.env.TURSO_DATABASE_URL?.trim();
const tursoAuthToken = process.env.TURSO_AUTH_TOKEN?.trim();
const db = createClient({
  url: tursoDatabaseUrl || `file:${localDatabasePath}`,
  authToken: tursoAuthToken || undefined,
});

const schema = [
`CREATE TABLE IF NOT EXISTS registrations (
 id INTEGER PRIMARY KEY AUTOINCREMENT, public_id TEXT NOT NULL UNIQUE,
 role TEXT NOT NULL CHECK(role IN ('driver','passenger')), name TEXT NOT NULL, phone TEXT NOT NULL,
 area TEXT NOT NULL, availability TEXT NOT NULL, seats INTEGER,
 rules_accepted INTEGER NOT NULL CHECK(rules_accepted = 1),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','archived')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')), reviewed_at TEXT,
 CHECK((role = 'driver' AND seats BETWEEN 1 AND 4) OR (role = 'passenger' AND seats IS NULL))
)`,
`CREATE INDEX IF NOT EXISTS idx_registrations_status_created ON registrations(status, created_at DESC)`,
`CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
 phone TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member','driver','admin')),
 active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`,
`CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`,
`CREATE TABLE IF NOT EXISTS rides (
 id INTEGER PRIMARY KEY AUTOINCREMENT, driver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 area TEXT NOT NULL, destination TEXT NOT NULL DEFAULT 'ICC Angers', availability TEXT NOT NULL,
 departure_time TEXT NOT NULL DEFAULT '', seats_total INTEGER NOT NULL CHECK(seats_total BETWEEN 1 AND 4),
 notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`,
`CREATE TABLE IF NOT EXISTS bookings (
 id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
 passenger_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','declined','cancelled')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(ride_id, passenger_id)
)`,
`CREATE INDEX IF NOT EXISTS idx_rides_status ON rides(status, created_at DESC)`,
`CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at)`
];
const ready = (async () => {
  await db.execute('PRAGMA foreign_keys = ON');
  await db.batch(schema.map(sql => ({ sql, args: [] })), 'write');
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const email = process.env.ADMIN_EMAIL.trim().toLowerCase();
    const found = await db.execute({sql:'SELECT id FROM users WHERE email=?',args:[email]});
    if (!found.rows.length) {
      await db.execute({sql:'INSERT INTO users(name,email,phone,password_hash,role) VALUES(?,?,?,?,?)',args:[process.env.ADMIN_NAME || 'Administrateur ICC',email,process.env.ADMIN_PHONE || '',bcrypt.hashSync(process.env.ADMIN_PASSWORD,12),'admin']});
      console.log('Compte administrateur initial créé.');
    } else {
      const promoted = await db.execute({sql:"UPDATE users SET role='admin' WHERE email=? AND role!='admin'",args:[email]});
      if (Number(promoted.rowsAffected)) console.log('Rôle administrateur appliqué au compte configuré.');
    }
  }
})();
const query = async (sql,args=[]) => (await db.execute({sql,args})).rows;
const one = async (sql,args=[]) => (await query(sql,args))[0] || null;
const run = async (sql,args=[]) => db.execute({sql,args});
const idOf = result => Number(result.lastInsertRowid);

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({contentSecurityPolicy:false}));
app.use(express.json({limit:'12kb'}));
app.use('/api/',rateLimit({windowMs:15*60*1000,limit:100,standardHeaders:'draft-7',legacyHeaders:false}));
app.use((req,res,next)=>{const raw=req.headers.cookie||'';const m=raw.match(/(?:^|; )icc_session=([^;]+)/);req.cookies={icc_session:m?decodeURIComponent(m[1]):null};next();});
app.use(async (req,res,next)=>{try{await ready;next();}catch(e){console.error('Database initialization failed:',e);res.status(503).json({error:'Base de données momentanément indisponible.'});}});
app.use(express.static(__dirname,{extensions:['html']}));
const clean=v=>typeof v==='string'?v.trim():'';
const emailOk=v=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)&&v.length<=190;
const tokenHash=t=>crypto.createHash('sha256').update(t).digest('hex');
async function issueSession(userId,res){
 const token=crypto.randomBytes(32).toString('base64url');
 const expires=new Date(Date.now()+7*24*60*60*1000).toISOString();
 await run('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',[tokenHash(token),userId,expires]);
 res.cookie('icc_session',token,{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',path:'/',maxAge:7*24*60*60*1000});
}
async function auth(req,res,next){
 try{
  const token=req.cookies?.icc_session;if(!token)return res.status(401).json({error:'Veuillez vous connecter.'});
  const row=await one(`SELECT u.id,u.name,u.email,u.phone,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1`,[tokenHash(token),new Date().toISOString()]);
  if(!row)return res.status(401).json({error:'Session expirée. Reconnectez-vous.'});req.user=row;next();
 }catch(e){next(e);}
}
const requireRole=(...roles)=>(req,res,next)=>roles.includes(req.user.role)?next():res.status(403).json({error:'Action non autorisée pour ce profil.'});
const asyncRoute=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);

app.post('/api/auth/register',asyncRoute(async(req,res)=>{
 const name=clean(req.body?.name),email=clean(req.body?.email).toLowerCase(),phone=clean(req.body?.phone),password=String(req.body?.password||'');
 if(name.length<2||name.length>80||!emailOk(email)||!/^[+()\d .-]{8,20}$/.test(phone)||password.length<10||password.length>100)return res.status(400).json({error:'Vérifiez les champs. Le mot de passe doit contenir au moins 10 caractères.'});
 try{const info=await run("INSERT INTO users(name,email,phone,password_hash,role) VALUES(?,?,?,?, 'member')",[name,email,phone,bcrypt.hashSync(password,12)]);const id=idOf(info);await issueSession(id,res);res.status(201).json({user:{id,name,email,phone,role:'member'}});}catch(e){if(/unique|constraint/i.test(String(e.message)))return res.status(409).json({error:'Cette adresse e-mail possède déjà un compte.'});throw e;}
}));
app.post('/api/auth/login',asyncRoute(async(req,res)=>{
 const email=clean(req.body?.email).toLowerCase(),password=String(req.body?.password||'');const user=await one('SELECT * FROM users WHERE email=? AND active=1',[email]);
 if(!user||!bcrypt.compareSync(password,user.password_hash))return res.status(401).json({error:'Adresse e-mail ou mot de passe incorrect.'});
 await issueSession(user.id,res);res.json({user:{id:user.id,name:user.name,email:user.email,phone:user.phone,role:user.role}});
}));
app.get('/api/auth/me',auth,(req,res)=>res.json({user:req.user}));
app.post('/api/auth/logout',asyncRoute(async(req,res)=>{const token=req.cookies?.icc_session;if(token)await run('DELETE FROM sessions WHERE token_hash=?',[tokenHash(token)]);res.clearCookie('icc_session',{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',path:'/'});res.json({message:'Déconnexion effectuée.'});}));

app.get('/api/rides',asyncRoute(async(req,res)=>{
 const area=clean(req.query.area).slice(0,80);let rows=await query(`SELECT r.id,r.area,r.destination,r.availability,r.departure_time AS departureTime,r.seats_total AS seatsTotal,(r.seats_total-COUNT(CASE WHEN b.status IN ('pending','accepted') THEN 1 END)) AS seatsAvailable FROM rides r LEFT JOIN bookings b ON b.ride_id=r.id WHERE r.status='open' GROUP BY r.id ORDER BY r.created_at DESC`);
 const approvedDrivers=await query("SELECT public_id AS id,area,'ICC Angers' AS destination,availability,'' AS departureTime,seats AS seatsTotal,seats AS seatsAvailable FROM registrations WHERE role='driver' AND status='approved' AND seats>0 ORDER BY created_at DESC");
 rows=[...rows,...approvedDrivers];
 if(area)rows=rows.filter(x=>x.area.toLocaleLowerCase('fr').includes(area.toLocaleLowerCase('fr')));res.json({rides:rows});
}));
app.post('/api/rides',auth,requireRole('driver','admin'),asyncRoute(async(req,res)=>{
 const area=clean(req.body?.area),destination=clean(req.body?.destination)||'ICC Angers',availability=clean(req.body?.availability),departure=clean(req.body?.departureTime),notes=clean(req.body?.notes),seats=Number(req.body?.seatsTotal);
 if(area.length<2||area.length>80||destination.length>100||!['Culte du dimanche','Réunion en semaine','Atmosphère de prière - Adoration','Prière des STAR','Atmosphère de prière - Adoration et Prière des STAR','À convenir'].includes(availability)||!Number.isInteger(seats)||seats<1||seats>4||departure.length>60||notes.length>300)return res.status(400).json({error:'Vérifiez les informations du trajet.'});
 const info=await run('INSERT INTO rides(driver_id,area,destination,availability,departure_time,seats_total,notes) VALUES(?,?,?,?,?,?,?)',[req.user.id,area,destination,availability,departure,seats,notes]);res.status(201).json({id:idOf(info),message:'Votre proposition de trajet est publiée.'});
}));
app.get('/api/account/summary',auth,asyncRoute(async(req,res)=>{
 const rides=await query('SELECT r.id,r.area,r.destination,r.availability,r.departure_time AS departureTime,r.seats_total AS seatsTotal,r.status FROM rides r WHERE r.driver_id=? ORDER BY r.created_at DESC',[req.user.id]);
 const bookings=await query('SELECT b.id,b.status,b.created_at AS createdAt,r.area,r.availability,r.departure_time AS departureTime,u.name AS passengerName,u.phone AS passengerPhone FROM bookings b JOIN rides r ON r.id=b.ride_id JOIN users u ON u.id=b.passenger_id WHERE r.driver_id=? ORDER BY b.created_at DESC',[req.user.id]);
 const myBookings=await query('SELECT b.id,b.status,r.id AS rideId,r.area,r.destination,r.availability,r.departure_time AS departureTime FROM bookings b JOIN rides r ON r.id=b.ride_id WHERE b.passenger_id=? ORDER BY b.created_at DESC',[req.user.id]);res.json({rides,bookings,myBookings});
}));
app.post('/api/rides/:id/book',auth,requireRole('member','driver'),asyncRoute(async(req,res)=>{
 const ride=await one("SELECT * FROM rides WHERE id=? AND status='open'",[Number(req.params.id)]);if(!ride)return res.status(404).json({error:'Trajet introuvable ou fermé.'});if(Number(ride.driver_id)===Number(req.user.id))return res.status(400).json({error:'Vous ne pouvez pas réserver votre propre trajet.'});
 try{const result=await run("INSERT INTO bookings(ride_id,passenger_id) SELECT id,? FROM rides WHERE id=? AND status='open' AND (SELECT COUNT(*) FROM bookings WHERE ride_id=? AND status IN ('pending','accepted')) < seats_total",[req.user.id,ride.id,ride.id]);if(!Number(result.rowsAffected))return res.status(409).json({error:'Ce trajet est complet ou vient d’être fermé.'});res.status(201).json({message:'Votre demande est envoyée au conducteur et une place est réservée en attendant sa réponse.'});}catch(e){if(/unique|constraint/i.test(String(e.message)))return res.status(409).json({error:'Vous avez déjà demandé ce trajet.'});throw e;}
}));
app.patch('/api/bookings/:id',auth,requireRole('driver','admin'),asyncRoute(async(req,res)=>{
 const status=req.body?.status;if(!['accepted','declined'].includes(status))return res.status(400).json({error:'Statut invalide.'});const booking=await one('SELECT b.id,r.driver_id,r.seats_total,r.id AS ride_id FROM bookings b JOIN rides r ON r.id=b.ride_id WHERE b.id=?',[Number(req.params.id)]);
 if(!booking||(req.user.role!=='admin'&&Number(booking.driver_id)!==Number(req.user.id)))return res.status(404).json({error:'Demande introuvable.'});
 if(status==='accepted'){const count=await one("SELECT COUNT(*) AS n FROM bookings WHERE ride_id=? AND status IN ('pending','accepted') AND id<>?",[booking.ride_id,booking.id]);if(Number(count.n)>=Number(booking.seats_total))return res.status(409).json({error:'Plus de place disponible.'});}
 await run('UPDATE bookings SET status=? WHERE id=?',[status,booking.id]);res.json({message:'Demande mise à jour.'});
}));
app.patch('/api/rides/:id',auth,requireRole('driver','admin'),asyncRoute(async(req,res)=>{
 const status=req.body?.status;if(!['open','closed'].includes(status))return res.status(400).json({error:'Statut invalide.'});const result=await run("UPDATE rides SET status=? WHERE id=? AND (?='admin' OR driver_id=?)",[status,Number(req.params.id),req.user.role,req.user.id]);if(!Number(result.rowsAffected))return res.status(404).json({error:'Trajet introuvable.'});res.json({message:'Trajet mis à jour.'});
}));
app.post('/api/registrations',asyncRoute(async(req,res)=>{
 const {role,name,phone,area,availability,seats,rules}=req.body||{};const n=clean(name),ph=clean(phone),a=clean(area),av=clean(availability);
 if(!['driver','passenger'].includes(role)||n.length<2||n.length>80||!/^[+()\d .-]{8,20}$/.test(ph)||a.length<2||a.length>80||!['Culte du dimanche','Réunion en semaine','Atmosphère de prière - Adoration','Prière des STAR','Atmosphère de prière - Adoration et Prière des STAR','À convenir'].includes(av)||rules!==true||(role==='driver'&&![1,2,3,4].includes(Number(seats))))return res.status(400).json({error:'Veuillez vérifier les champs obligatoires et accepter les règles.'});
 await run('INSERT INTO registrations(public_id,role,name,phone,area,availability,seats,rules_accepted) VALUES(?,?,?,?,?,?,?,1)',[crypto.randomUUID(),role,n,ph,a,av,role==='driver'?Number(seats):null]);res.status(201).json({message:'Votre inscription a bien été enregistrée. Elle sera visible après validation du comité.'});
}));
app.get('/api/admin/registrations',auth,requireRole('admin'),asyncRoute(async(req,res)=>{const status=['pending','approved','rejected','archived'].includes(req.query.status)?req.query.status:'pending';const registrations=await query('SELECT public_id AS id,role,name,phone,area,availability,seats,status,created_at AS createdAt FROM registrations WHERE status=? ORDER BY created_at DESC',[status]);res.json({registrations});}));
app.patch('/api/admin/registrations/:id',auth,requireRole('admin'),asyncRoute(async(req,res)=>{const status=req.body?.status;if(!['approved','rejected','archived','pending'].includes(status))return res.status(400).json({error:'Statut invalide.'});const r=await run("UPDATE registrations SET status=?,reviewed_at=datetime('now') WHERE public_id=?",[status,req.params.id]);if(!Number(r.rowsAffected))return res.status(404).json({error:'Inscription introuvable.'});res.json({message:'Statut mis à jour.'});}));
app.get('/api/admin/users',auth,requireRole('admin'),asyncRoute(async(req,res)=>res.json({users:await query('SELECT id,name,email,phone,role,active,created_at AS createdAt FROM users ORDER BY created_at DESC')})));
app.patch('/api/admin/users/:id',auth,requireRole('admin'),asyncRoute(async(req,res)=>{const role=req.body?.role,active=req.body?.active;if(role!==undefined&&!['member','driver','admin'].includes(role))return res.status(400).json({error:'Profil invalide.'});if(active!==undefined&&typeof active!=='boolean')return res.status(400).json({error:'État invalide.'});if(Number(req.params.id)===Number(req.user.id)&&active===false)return res.status(400).json({error:'Vous ne pouvez pas désactiver votre propre compte.'});const result=await run('UPDATE users SET role=COALESCE(?,role),active=COALESCE(?,active) WHERE id=?',[role??null,active===undefined?null:Number(active),Number(req.params.id)]);if(!Number(result.rowsAffected))return res.status(404).json({error:'Compte introuvable.'});res.json({message:'Compte mis à jour.'});}));
app.get('/api/health',asyncRoute(async(req,res)=>{await one('SELECT 1 AS ok');res.json({ok:true,database:'connected'});}));
app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:'Une erreur interne est survenue.'});});
if(require.main===module){app.listen(PORT,()=>console.log(`Covoiturage ICC Angers disponible sur http://localhost:${PORT}`));}
module.exports={app,ready};
