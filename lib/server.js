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
const SESSION_DURATION_MS = 15 * 60 * 1000;
const parisDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Paris',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const parisOffsetFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Paris',
  timeZoneName: 'longOffset',
});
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
 area TEXT NOT NULL, availability TEXT NOT NULL, seats INTEGER, email TEXT, password_hash TEXT,
 user_id INTEGER REFERENCES users(id), assigned_driver_id INTEGER REFERENCES users(id),
 assigned_ride_id INTEGER REFERENCES rides(id), assigned_at TEXT, cancelled_at TEXT,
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
 registration_id INTEGER UNIQUE REFERENCES registrations(id),
 area TEXT NOT NULL, destination TEXT NOT NULL DEFAULT 'ICC Angers', availability TEXT NOT NULL,
 departure_time TEXT NOT NULL DEFAULT '', seats_total INTEGER NOT NULL CHECK(seats_total BETWEEN 1 AND 4),
 notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
 cancellation_reason TEXT, cancelled_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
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
  const registrationColumns=await db.execute('PRAGMA table_info(registrations)');
  const existingRegistrationColumns=new Set(registrationColumns.rows.map(column=>column.name));
  if(!existingRegistrationColumns.has('email'))await db.execute('ALTER TABLE registrations ADD COLUMN email TEXT');
  if(!existingRegistrationColumns.has('password_hash'))await db.execute('ALTER TABLE registrations ADD COLUMN password_hash TEXT');
  if(!existingRegistrationColumns.has('user_id'))await db.execute('ALTER TABLE registrations ADD COLUMN user_id INTEGER REFERENCES users(id)');
  if(!existingRegistrationColumns.has('assigned_driver_id'))await db.execute('ALTER TABLE registrations ADD COLUMN assigned_driver_id INTEGER REFERENCES users(id)');
  if(!existingRegistrationColumns.has('assigned_ride_id'))await db.execute('ALTER TABLE registrations ADD COLUMN assigned_ride_id INTEGER REFERENCES rides(id)');
  if(!existingRegistrationColumns.has('assigned_at'))await db.execute('ALTER TABLE registrations ADD COLUMN assigned_at TEXT');
  if(!existingRegistrationColumns.has('cancelled_at'))await db.execute('ALTER TABLE registrations ADD COLUMN cancelled_at TEXT');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_registrations_user_passenger ON registrations(user_id,role,cancelled_at)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_registrations_assigned_ride ON registrations(assigned_ride_id,status)');
  const rideColumns=await db.execute('PRAGMA table_info(rides)');
  const existingRideColumns=new Set(rideColumns.rows.map(column=>column.name));
  if(!existingRideColumns.has('registration_id'))await db.execute('ALTER TABLE rides ADD COLUMN registration_id INTEGER REFERENCES registrations(id)');
  if(!existingRideColumns.has('cancellation_reason'))await db.execute('ALTER TABLE rides ADD COLUMN cancellation_reason TEXT');
  if(!existingRideColumns.has('cancelled_at'))await db.execute('ALTER TABLE rides ADD COLUMN cancelled_at TEXT');
  await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_rides_registration ON rides(registration_id)');
  await db.execute({sql:`INSERT INTO rides(driver_id,registration_id,area,availability,seats_total)
    SELECT r.user_id,r.id,r.area,r.availability,r.seats
    FROM registrations r
    WHERE r.role='driver' AND r.status='approved' AND r.user_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM rides ride WHERE ride.registration_id=r.id)`,args:[]});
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
let weeklyResetBoundary = '';
function getParisWeekStart(){
 const dateParts=Object.fromEntries(parisDateFormatter.formatToParts(new Date()).map(part=>[part.type,part.value]));
 const localDate=Date.UTC(Number(dateParts.year),Number(dateParts.month)-1,Number(dateParts.day));
 const mondayDate=localDate-((new Date(localDate).getUTCDay()+6)%7)*24*60*60*1000;
 const offsetName=parisOffsetFormatter.formatToParts(new Date(mondayDate+12*60*60*1000)).find(part=>part.type==='timeZoneName')?.value||'GMT';
 const offsetMatch=offsetName.match(/GMT([+-])(\d{2}):(\d{2})/);
 const offsetMinutes=offsetMatch?(Number(offsetMatch[2])*60+Number(offsetMatch[3]))*(offsetMatch[1]==='+'?1:-1):0;
 return new Date(mondayDate-offsetMinutes*60*1000).toISOString().slice(0,19).replace('T',' ');
}
async function resetWeeklyReservations(){
 const boundary=getParisWeekStart();
 if(boundary===weeklyResetBoundary)return;
 const tx=await db.transaction('write');
 try{
  await tx.execute({sql:"UPDATE bookings SET status='cancelled' WHERE status IN ('pending','accepted') AND created_at<?",args:[boundary]});
  await tx.execute({sql:"UPDATE registrations SET assigned_ride_id=NULL,assigned_at=NULL WHERE role='passenger' AND assigned_ride_id IS NOT NULL AND cancelled_at IS NULL AND created_at<?",args:[boundary]});
  await tx.commit();
  weeklyResetBoundary=boundary;
 }catch(error){await tx.rollback();throw error;}
}
const query = async (sql,args=[]) => (await db.execute({sql,args})).rows;
const one = async (sql,args=[]) => (await query(sql,args))[0] || null;
const run = async (sql,args=[]) => db.execute({sql,args});
const idOf = result => Number(result.lastInsertRowid);

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({contentSecurityPolicy:false}));
app.use(express.json({limit:'12kb'}));
app.use('/api/',rateLimit({windowMs:15*60*1000,limit:100,standardHeaders:'draft-7',legacyHeaders:false}));
app.use('/api/',(req,res,next)=>{res.set('Cache-Control','no-store');next();});
app.use((req,res,next)=>{const raw=req.headers.cookie||'';const m=raw.match(/(?:^|; )icc_session=([^;]+)/);req.cookies={icc_session:m?decodeURIComponent(m[1]):null};next();});
app.use(async (req,res,next)=>{try{await ready;next();}catch(e){console.error('Database initialization failed:',e);res.status(503).json({error:'Base de données momentanément indisponible.'});}});
app.use('/api/',async(req,res,next)=>{try{await resetWeeklyReservations();next();}catch(error){next(error);}});
app.use(express.static(__dirname,{extensions:['html']}));
const clean=v=>typeof v==='string'?v.trim():'';
const normalizedName=v=>clean(v).toLocaleLowerCase('fr').replace(/\s+/g,' ');
const normalizedPhone=v=>clean(v).replace(/\D/g,'');
const emailOk=v=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)&&v.length<=190;
const tokenHash=t=>crypto.createHash('sha256').update(t).digest('hex');
async function issueSession(userId,res){
 const token=crypto.randomBytes(32).toString('base64url');
 const expires=new Date(Date.now()+SESSION_DURATION_MS).toISOString();
 await run('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',[tokenHash(token),userId,expires]);
 res.cookie('icc_session',token,{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',path:'/',maxAge:SESSION_DURATION_MS});
}
async function auth(req,res,next){
 try{
  const token=req.cookies?.icc_session;if(!token)return res.status(401).json({error:'Veuillez vous connecter.'});
  const row=await one(`SELECT u.id,u.name,u.email,u.phone,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1`,[tokenHash(token),new Date().toISOString()]);
  if(!row)return res.status(401).json({error:'Session expirée. Reconnectez-vous.'});req.user=row;next();
 }catch(e){next(e);}
}
async function optionalAuth(req,res,next){
 try{
  const token=req.cookies?.icc_session;
  if(token)req.user=await one(`SELECT u.id,u.name,u.email,u.phone,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1`,[tokenHash(token),new Date().toISOString()]);
  next();
 }catch(e){next(e);}
}
const requireRole=(...roles)=>(req,res,next)=>roles.includes(req.user.role)?next():res.status(403).json({error:'Action non autorisée pour ce profil.'});
const asyncRoute=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);

app.post('/api/auth/register',asyncRoute(async(req,res)=>{
 const profile=clean(req.body?.profile);
 const name=clean(req.body?.name),email=clean(req.body?.email).toLowerCase(),phone=clean(req.body?.phone),password=String(req.body?.password||'');
 if(name.length<2||name.length>80||!emailOk(email)||!/^[+()\d .-]{8,20}$/.test(phone)||password.length<10||password.length>100||!['driver','passenger'].includes(profile))return res.status(400).json({error:'Vérifiez les champs, choisissez un profil et utilisez un mot de passe d’au moins 10 caractères.'});
 const tx=await db.transaction('write');
 try{
  const info=await tx.execute({sql:"INSERT INTO users(name,email,phone,password_hash,role) VALUES(?,?,?,?, 'member')",args:[name,email,phone,bcrypt.hashSync(password,12)]});
  const id=Number(info.lastInsertRowid);
  let linkedPassengerRequest=false;
  if(profile==='passenger'){
   const candidates=await tx.execute({sql:`SELECT id,name,phone FROM registrations
    WHERE role='passenger' AND LOWER(TRIM(email))=LOWER(?) AND user_id IS NULL
     AND cancelled_at IS NULL AND status IN ('pending','approved') AND created_at>=datetime('now','-7 days')
    ORDER BY created_at DESC`,args:[email]});
   const match=candidates.rows.find(row=>normalizedName(row.name)===normalizedName(name)&&normalizedPhone(row.phone)===normalizedPhone(phone));
   if(match){
    await tx.execute({sql:"UPDATE registrations SET user_id=? WHERE id=? AND user_id IS NULL AND cancelled_at IS NULL AND status IN ('pending','approved')",args:[id,match.id]});
    linkedPassengerRequest=true;
   }
  }
  const token=crypto.randomBytes(32).toString('base64url');
  const expires=new Date(Date.now()+SESSION_DURATION_MS).toISOString();
  await tx.execute({sql:'INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',args:[tokenHash(token),id,expires]});
  await tx.commit();
  res.cookie('icc_session',token,{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',path:'/',maxAge:SESSION_DURATION_MS});
  res.status(201).json({user:{id,name,email,phone,role:'member'},requiresDriverApplication:profile==='driver',linkedPassengerRequest});
 }catch(e){await tx.rollback();if(/unique|constraint/i.test(String(e.message)))return res.status(409).json({error:'Cette adresse e-mail possède déjà un compte.'});throw e;}
}));
app.post('/api/auth/login',asyncRoute(async(req,res)=>{
 const email=clean(req.body?.email).toLowerCase(),password=String(req.body?.password||'');const user=await one('SELECT * FROM users WHERE email=? AND active=1',[email]);
 if(!user||!bcrypt.compareSync(password,user.password_hash))return res.status(401).json({error:'Adresse e-mail ou mot de passe incorrect.'});
 await issueSession(user.id,res);res.json({user:{id:user.id,name:user.name,email:user.email,phone:user.phone,role:user.role}});
}));
app.get('/api/auth/me',auth,(req,res)=>res.json({user:req.user}));
app.post('/api/auth/logout',asyncRoute(async(req,res)=>{const token=req.cookies?.icc_session;if(token)await run('DELETE FROM sessions WHERE token_hash=?',[tokenHash(token)]);res.clearCookie('icc_session',{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',path:'/'});res.json({message:'Déconnexion effectuée.'});}));

app.get('/api/rides',asyncRoute(async(req,res)=>{
 const area=clean(req.query.area).slice(0,80);let rows=await query(`SELECT r.id,r.area,r.destination,r.availability,r.departure_time AS departureTime,r.seats_total AS seatsTotal,
  MAX(0,r.seats_total-(SELECT COUNT(*) FROM bookings b WHERE b.ride_id=r.id AND b.status IN ('pending','accepted'))-(SELECT COUNT(*) FROM registrations p WHERE p.assigned_ride_id=r.id AND p.status IN ('pending','approved') AND p.cancelled_at IS NULL AND p.created_at>=datetime('now','-7 days'))) AS seatsAvailable
  FROM rides r WHERE r.status='open' AND r.cancelled_at IS NULL ORDER BY r.created_at DESC`);
 const approvedDrivers=await query("SELECT r.public_id AS id,r.area,'ICC Angers' AS destination,r.availability,'' AS departureTime,r.seats AS seatsTotal,r.seats AS seatsAvailable FROM registrations r WHERE r.role='driver' AND r.status='approved' AND r.seats>0 AND r.user_id IS NULL ORDER BY r.created_at DESC");
 rows=[...rows,...approvedDrivers];
 if(area)rows=rows.filter(x=>x.area.toLocaleLowerCase('fr').includes(area.toLocaleLowerCase('fr')));res.json({rides:rows});
}));
app.post('/api/rides',auth,requireRole('driver','admin'),asyncRoute(async(req,res)=>{
 const area=clean(req.body?.area),destination=clean(req.body?.destination)||'ICC Angers',availability=clean(req.body?.availability),departure=clean(req.body?.departureTime),notes=clean(req.body?.notes),seats=Number(req.body?.seatsTotal);
 if(area.length<2||area.length>80||destination.length>100||!['Culte du dimanche','Réunion en semaine','Atmosphère de prière - Adoration','Prière des STAR','Atmosphère de prière - Adoration et Prière des STAR','À convenir'].includes(availability)||!Number.isInteger(seats)||seats<1||seats>4||departure.length>60||notes.length>300)return res.status(400).json({error:'Vérifiez les informations du trajet.'});
 const info=await run('INSERT INTO rides(driver_id,area,destination,availability,departure_time,seats_total,notes) VALUES(?,?,?,?,?,?,?)',[req.user.id,area,destination,availability,departure,seats,notes]);res.status(201).json({id:idOf(info),message:'Votre proposition de trajet est publiée.'});
}));
app.get('/api/account/summary',auth,asyncRoute(async(req,res)=>{
 const rides=await query(`SELECT r.id,r.area,r.destination,r.availability,r.departure_time AS departureTime,r.seats_total AS seatsTotal,
  MAX(0,r.seats_total-(SELECT COUNT(*) FROM bookings b WHERE b.ride_id=r.id AND b.status IN ('pending','accepted'))-(SELECT COUNT(*) FROM registrations p WHERE p.assigned_ride_id=r.id AND p.status IN ('pending','approved') AND p.cancelled_at IS NULL AND p.created_at>=datetime('now','-7 days'))) AS seatsAvailable,
  r.notes,r.status,r.cancellation_reason AS cancellationReason,r.cancelled_at AS cancelledAt
  FROM rides r WHERE r.driver_id=? ORDER BY r.created_at DESC`,[req.user.id]);
 const bookings=await query('SELECT b.id,b.status,b.created_at AS createdAt,r.area,r.availability,r.departure_time AS departureTime,u.name AS passengerName,u.phone AS passengerPhone FROM bookings b JOIN rides r ON r.id=b.ride_id JOIN users u ON u.id=b.passenger_id WHERE r.driver_id=? ORDER BY b.created_at DESC',[req.user.id]);
 const myBookings=await query('SELECT b.id,b.status,r.id AS rideId,r.area,r.destination,r.availability,r.departure_time AS departureTime,r.status AS rideStatus,r.cancelled_at AS rideCancelledAt,r.cancellation_reason AS rideCancellationReason FROM bookings b JOIN rides r ON r.id=b.ride_id WHERE b.passenger_id=? ORDER BY b.created_at DESC',[req.user.id]);res.json({rides,bookings,myBookings});
}));
app.get('/api/account/passenger-requests',auth,asyncRoute(async(req,res)=>{
 const requests=await query(`SELECT p.public_id AS id,p.name,p.email,p.phone,p.area,p.availability,
  CASE WHEN p.cancelled_at IS NOT NULL THEN 'cancelled' WHEN p.status IN ('pending','approved') AND p.created_at<datetime('now','-7 days') THEN 'expired' ELSE p.status END AS status,
  p.cancelled_at AS cancelledAt,
  p.assigned_at AS assignedAt,u.name AS driverName,u.phone AS driverPhone,r.id AS rideId,r.area AS rideArea,r.destination AS rideDestination
  FROM registrations p LEFT JOIN users u ON u.id=p.assigned_driver_id LEFT JOIN rides r ON r.id=p.assigned_ride_id
  WHERE p.user_id=? AND p.role='passenger' ORDER BY p.created_at DESC`,[req.user.id]);
 res.json({requests});
}));
app.patch('/api/account/passenger-requests/:id',auth,asyncRoute(async(req,res)=>{
 const name=clean(req.body?.name),phone=clean(req.body?.phone),area=clean(req.body?.area),availability=clean(req.body?.availability);
 if(name.length<2||name.length>80||!/^[+()\d .-]{8,20}$/.test(phone)||area.length<2||area.length>80||!['Culte du dimanche','Réunion en semaine','Atmosphère de prière - Adoration','Prière des STAR','Atmosphère de prière - Adoration et Prière des STAR','À convenir'].includes(availability))return res.status(400).json({error:'Vérifiez votre nom, votre téléphone, votre quartier et votre disponibilité.'});
 const result=await run(`UPDATE registrations SET name=?,phone=?,area=?,availability=?,assigned_driver_id=NULL,assigned_ride_id=NULL,assigned_at=NULL,created_at=datetime('now')
  WHERE public_id=? AND user_id=? AND role='passenger' AND cancelled_at IS NULL AND status IN ('pending','approved') AND created_at>=datetime('now','-7 days')`,
 [name,phone,area,availability,req.params.id,req.user.id]);
 if(!Number(result.rowsAffected))return res.status(404).json({error:'Demande passager introuvable ou non modifiable.'});
 res.json({message:'Votre demande a été modifiée. Si un conducteur l’avait prise en charge, elle lui est de nouveau proposée.'});
}));
app.post('/api/account/passenger-requests/:id/cancel',auth,asyncRoute(async(req,res)=>{
 const result=await run(`UPDATE registrations SET cancelled_at=datetime('now'),assigned_driver_id=NULL,assigned_ride_id=NULL,assigned_at=NULL
  WHERE public_id=? AND user_id=? AND role='passenger' AND cancelled_at IS NULL AND status IN ('pending','approved') AND created_at>=datetime('now','-7 days')`,
 [req.params.id,req.user.id]);
 if(!Number(result.rowsAffected))return res.status(404).json({error:'Demande passager introuvable ou déjà annulée.'});
 res.json({message:'Votre demande passager a été annulée.'});
}));
app.get('/api/admin/cancellations',auth,requireRole('admin'),asyncRoute(async(req,res)=>{
 const cancellations=await query(`SELECT r.id,r.area,r.destination,r.availability,r.departure_time AS departureTime,
  r.cancellation_reason AS reason,r.cancelled_at AS cancelledAt,u.name AS driverName,u.email AS driverEmail
  FROM rides r JOIN users u ON u.id=r.driver_id WHERE r.cancelled_at IS NOT NULL ORDER BY r.cancelled_at DESC`);
 res.json({cancellations});
}));
app.get('/api/passenger-requests',auth,requireRole('driver'),asyncRoute(async(req,res)=>{
 const requests=await query(`SELECT p.public_id AS id,p.name,p.area,p.availability,p.status,p.assigned_driver_id AS assignedDriverId,
  CASE WHEN p.assigned_driver_id=? THEN p.phone ELSE NULL END AS phone,p.assigned_at AS assignedAt,
  r.id AS rideId,r.area AS rideArea,r.destination AS rideDestination
  FROM registrations p LEFT JOIN rides r ON r.id=p.assigned_ride_id
  WHERE p.role='passenger' AND p.status IN ('pending','approved') AND p.cancelled_at IS NULL
   AND p.created_at>=datetime('now','-7 days') AND (p.assigned_driver_id IS NULL OR p.assigned_driver_id=?)
  ORDER BY CASE WHEN p.assigned_driver_id=? THEN 0 ELSE 1 END,p.created_at DESC`,[req.user.id,req.user.id,req.user.id]);
 res.json({requests});
}));
app.post('/api/passenger-requests/:id/accept',auth,requireRole('driver'),asyncRoute(async(req,res)=>{
 const tx=await db.transaction('write');
 try{
  const found=await tx.execute({sql:`SELECT id,area FROM registrations
   WHERE public_id=? AND role='passenger' AND status IN ('pending','approved') AND assigned_driver_id IS NULL AND cancelled_at IS NULL AND created_at>=datetime('now','-7 days')`,args:[req.params.id]});
  const passenger=found.rows[0];
  if(!passenger){await tx.rollback();return res.status(404).json({error:'Demande passager introuvable ou déjà prise en charge.'});}
  const matchedRide=await tx.execute({sql:`SELECT r.id,r.area,r.destination FROM rides r
   WHERE r.driver_id=? AND r.status='open' AND r.cancelled_at IS NULL
    AND LOWER(TRIM(r.area))=LOWER(TRIM(?))
    AND r.seats_total>(
     (SELECT COUNT(*) FROM bookings b WHERE b.ride_id=r.id AND b.status IN ('pending','accepted'))+
     (SELECT COUNT(*) FROM registrations p WHERE p.assigned_ride_id=r.id AND p.status IN ('pending','approved') AND p.cancelled_at IS NULL AND p.created_at>=datetime('now','-7 days')))
   ORDER BY r.created_at DESC LIMIT 1`,args:[req.user.id,passenger.area]});
  const ride=matchedRide.rows[0]||null;
  const updated=await tx.execute({sql:`UPDATE registrations SET assigned_driver_id=?,assigned_ride_id=?,assigned_at=datetime('now')
   WHERE id=? AND assigned_driver_id IS NULL AND cancelled_at IS NULL AND status IN ('pending','approved') AND created_at>=datetime('now','-7 days')`,args:[req.user.id,ride?.id??null,passenger.id]});
  if(!Number(updated.rowsAffected)){await tx.rollback();return res.status(409).json({error:'Cette demande vient d’être prise en charge par un autre conducteur.'});}
  await tx.commit();
  res.json({message:ride?`Passager pris en charge et associé à votre trajet ${ride.area} → ${ride.destination}.`:'Passager pris en charge. Aucun trajet ouvert avec une place disponible dans son quartier.',ride:ride?{id:ride.id,area:ride.area,destination:ride.destination}:null});
 }catch(error){await tx.rollback();throw error;}
}));
app.post('/api/passenger-requests/:id/release',auth,requireRole('driver'),asyncRoute(async(req,res)=>{
 const result=await run(`UPDATE registrations
  SET assigned_driver_id=NULL,assigned_ride_id=NULL,assigned_at=NULL
  WHERE public_id=? AND role='passenger' AND assigned_driver_id=? AND status IN ('pending','approved')
   AND cancelled_at IS NULL AND created_at>=datetime('now','-7 days')`,
 [req.params.id,req.user.id]);
 if(!Number(result.rowsAffected))return res.status(409).json({error:'Cette prise en charge ne peut plus être annulée.'});
 res.json({message:'Prise en charge annulée. La demande est de nouveau disponible pour les conducteurs.'});
}));
app.post('/api/rides/:id/book',auth,requireRole('member','driver','admin'),asyncRoute(async(req,res)=>{
 const rideId=Number(req.params.id),tx=await db.transaction('write');
 try{
  const found=await tx.execute({sql:"SELECT id,driver_id,seats_total,availability FROM rides WHERE id=? AND status='open' AND cancelled_at IS NULL",args:[rideId]});
  const ride=found.rows[0];
  if(!ride){await tx.rollback();return res.status(404).json({error:'Trajet introuvable ou fermé.'});}
  if(Number(ride.driver_id)===Number(req.user.id)){await tx.rollback();return res.status(400).json({error:'Vous ne pouvez pas réserver votre propre trajet.'});}
  if(req.user.role==='member'){
   const activeRequest=await tx.execute({sql:`SELECT b.ride_id FROM bookings b
    JOIN rides r ON r.id=b.ride_id
    WHERE b.passenger_id=? AND r.availability=? AND b.status IN ('pending','accepted')
    LIMIT 1`,args:[req.user.id,ride.availability]});
   if(activeRequest.rows.length){
    await tx.rollback();
    return res.status(409).json({error:Number(activeRequest.rows[0].ride_id)===rideId?'Vous avez une demande en cours sur ce trajet.':'Vous avez déjà une demande en cours pour cet événement.'});
   }
  }
  const capacity=await tx.execute({sql:`SELECT
   (SELECT COUNT(*) FROM bookings WHERE ride_id=? AND status IN ('pending','accepted'))+
   (SELECT COUNT(*) FROM registrations WHERE assigned_ride_id=? AND status IN ('pending','approved') AND cancelled_at IS NULL AND created_at>=datetime('now','-7 days')) AS occupied`,
   args:[rideId,rideId]});
  const existing=await tx.execute({sql:'SELECT id,status FROM bookings WHERE ride_id=? AND passenger_id=?',args:[rideId,req.user.id]});
  if(existing.rows.length){
   const booking=existing.rows[0];
   if(!['cancelled','declined'].includes(booking.status)){await tx.rollback();return res.status(409).json({error:'Vous avez déjà une demande en cours sur ce trajet.'});}
   if(Number(capacity.rows[0].occupied)>=Number(ride.seats_total)){await tx.rollback();return res.status(409).json({error:'Ce trajet est complet.'});}
   await tx.execute({sql:"UPDATE bookings SET status='pending',created_at=datetime('now') WHERE id=? AND status IN ('cancelled','declined')",args:[booking.id]});
  }else{
   if(Number(capacity.rows[0].occupied)>=Number(ride.seats_total)){await tx.rollback();return res.status(409).json({error:'Ce trajet est complet.'});}
   await tx.execute({sql:"INSERT INTO bookings(ride_id,passenger_id) VALUES(?,?)",args:[rideId,req.user.id]});
  }
  await tx.commit();
  res.status(201).json({message:'Votre demande est envoyée au conducteur et une place est réservée en attendant sa réponse.'});
 }catch(error){await tx.rollback();if(/unique|constraint/i.test(String(error.message)))return res.status(409).json({error:'Votre demande pour ce trajet n’a pas pu être créée. Actualisez la page et réessayez.'});throw error;}
}));
app.post('/api/bookings/:id/cancel',auth,requireRole('member','driver','admin'),asyncRoute(async(req,res)=>{
 const bookingId=Number(req.params.id);
 if(!Number.isSafeInteger(bookingId)||bookingId<1)return res.status(404).json({error:'Demande introuvable.'});
 const result=await run(`UPDATE bookings SET status='cancelled'
  WHERE id=? AND passenger_id=? AND status IN ('pending','accepted')
    AND EXISTS (SELECT 1 FROM rides WHERE rides.id=bookings.ride_id AND rides.cancelled_at IS NULL)`,[bookingId,req.user.id]);
 if(!Number(result.rowsAffected)){
  const booking=await one('SELECT b.status,r.status AS ride_status,r.cancelled_at FROM bookings b JOIN rides r ON r.id=b.ride_id WHERE b.id=? AND b.passenger_id=?',[bookingId,req.user.id]);
  if(!booking)return res.status(404).json({error:'Demande introuvable.'});
  return res.status(409).json({error:booking.status==='cancelled'?'Cette place a déjà été libérée.':'Cette demande ne peut plus être annulée.'});
 }
 res.json({message:'Votre place a été libérée.'});
}));
app.patch('/api/bookings/:id',auth,requireRole('driver','admin'),asyncRoute(async(req,res)=>{
 const status=req.body?.status;if(!['accepted','declined'].includes(status))return res.status(400).json({error:'Statut invalide.'});const booking=await one('SELECT b.id,r.driver_id,r.seats_total,r.id AS ride_id FROM bookings b JOIN rides r ON r.id=b.ride_id WHERE b.id=?',[Number(req.params.id)]);
 if(!booking||(req.user.role!=='admin'&&Number(booking.driver_id)!==Number(req.user.id)))return res.status(404).json({error:'Demande introuvable.'});
 if(status==='accepted'){const count=await one("SELECT COUNT(*) AS n FROM bookings WHERE ride_id=? AND status IN ('pending','accepted') AND id<>?",[booking.ride_id,booking.id]);if(Number(count.n)>=Number(booking.seats_total))return res.status(409).json({error:'Plus de place disponible.'});}
 await run('UPDATE bookings SET status=? WHERE id=?',[status,booking.id]);res.json({message:'Demande mise à jour.'});
}));
app.patch('/api/rides/:id',auth,requireRole('driver','admin'),asyncRoute(async(req,res)=>{
 const rideId=Number(req.params.id),ride=await one("SELECT * FROM rides WHERE id=? AND (?='admin' OR driver_id=?)",[rideId,req.user.role,req.user.id]);
 if(!ride)return res.status(404).json({error:'Trajet introuvable.'});
 if(ride.cancelled_at)return res.status(409).json({error:'Un trajet annulé ne peut plus être modifié.'});
 if(req.body?.status!==undefined){
  const status=req.body.status;if(!['open','closed'].includes(status))return res.status(400).json({error:'Statut invalide.'});
  await run('UPDATE rides SET status=? WHERE id=?',[status,rideId]);return res.json({message:'Trajet mis à jour.'});
 }
 const area=clean(req.body?.area),destination=clean(req.body?.destination),availability=clean(req.body?.availability),departure=clean(req.body?.departureTime),notes=clean(req.body?.notes),seats=Number(req.body?.seatsTotal);
 if(area.length<2||area.length>80||destination.length<2||destination.length>100||!['Culte du dimanche','Réunion en semaine','Atmosphère de prière - Adoration','Prière des STAR','Atmosphère de prière - Adoration et Prière des STAR','À convenir'].includes(availability)||!Number.isInteger(seats)||seats<1||seats>4||departure.length>60||notes.length>300)return res.status(400).json({error:'Vérifiez les informations du trajet.'});
 const activeBookings=await one(`SELECT COUNT(*)+(SELECT COUNT(*) FROM registrations WHERE assigned_ride_id=? AND status IN ('pending','approved') AND cancelled_at IS NULL AND created_at>=datetime('now','-7 days')) AS count
  FROM bookings WHERE ride_id=? AND status IN ('pending','accepted')`,[rideId,rideId]);
 if(seats<Number(activeBookings.count))return res.status(409).json({error:'Le nombre de places ne peut pas être inférieur aux demandes actives.'});
 await run('UPDATE rides SET area=?,destination=?,availability=?,departure_time=?,seats_total=?,notes=? WHERE id=?',[area,destination,availability,departure,seats,notes,rideId]);
 res.json({message:'Les modifications du trajet ont été enregistrées sans nouvelle validation.'});
}));
app.post('/api/rides/:id/cancel',auth,requireRole('driver','admin'),asyncRoute(async(req,res)=>{
 const rideId=Number(req.params.id),reason=clean(req.body?.reason);
 if(reason.length<5||reason.length>500)return res.status(400).json({error:'Indiquez un motif d’annulation entre 5 et 500 caractères.'});
 const ride=await one("SELECT id,cancelled_at FROM rides WHERE id=? AND (?='admin' OR driver_id=?)",[rideId,req.user.role,req.user.id]);
 if(!ride)return res.status(404).json({error:'Trajet introuvable.'});
 if(ride.cancelled_at)return res.status(409).json({error:'Ce trajet est déjà annulé.'});
 const tx=await db.transaction('write');
 try{
  const updated=await tx.execute({sql:"UPDATE rides SET status='closed',cancellation_reason=?,cancelled_at=datetime('now') WHERE id=? AND cancelled_at IS NULL",args:[reason,rideId]});
  if(!Number(updated.rowsAffected)){await tx.rollback();return res.status(409).json({error:'Ce trajet est déjà annulé.'});}
  await tx.execute({sql:"UPDATE bookings SET status='cancelled' WHERE ride_id=? AND status IN ('pending','accepted')",args:[rideId]});
  await tx.execute({sql:'UPDATE registrations SET assigned_driver_id=NULL,assigned_ride_id=NULL,assigned_at=NULL WHERE assigned_ride_id=?',args:[rideId]});
  await tx.commit();
 }catch(error){await tx.rollback();throw error;}
 res.json({message:'Trajet annulé. Le motif est visible uniquement par vous et l’administrateur.'});
}));
app.post('/api/registrations',optionalAuth,asyncRoute(async(req,res)=>{
 const {role,name,phone,area,availability,seats,password,rules}=req.body||{};const n=clean(name),email=req.user?.email||clean(req.body?.email).toLowerCase(),ph=clean(phone),a=clean(area),av=clean(availability);
 if(!['driver','passenger'].includes(role)||n.length<2||n.length>80||!emailOk(email)||!/^[+()\d .-]{8,20}$/.test(ph)||a.length<2||a.length>80||!['Culte du dimanche','Réunion en semaine','Atmosphère de prière - Adoration','Prière des STAR','Atmosphère de prière - Adoration et Prière des STAR','À convenir'].includes(av)||rules!==true||(role==='driver'&&(![1,2,3,4].includes(Number(seats))||(!req.user&&(typeof password!=='string'||password.length<10||password.length>100)))))return res.status(400).json({error:'Vérifiez les champs. Une demande conducteur nécessite un mot de passe de 10 à 100 caractères si vous n’êtes pas connecté.'});
 if(role==='driver'&&!req.user){
  const existingUser=await one('SELECT id FROM users WHERE email=?',[email]);
  if(existingUser)return res.status(409).json({error:'Cette adresse e-mail possède déjà un compte. Connectez-vous et demandez à un administrateur de vous attribuer le profil conducteur.'});
 }
 const passwordHash=role==='driver'&&!req.user?bcrypt.hashSync(password,12):null;
 await run('INSERT INTO registrations(public_id,role,name,phone,area,availability,seats,email,password_hash,user_id,rules_accepted) VALUES(?,?,?,?,?,?,?,?,?,?,1)',[crypto.randomUUID(),role,n,ph,a,av,role==='driver'?Number(seats):null,email,passwordHash,req.user?.id||null]);res.status(201).json({message:role==='driver'?req.user?'Votre demande a bien été enregistrée. Après validation par le comité, le rôle conducteur sera attribué à votre compte existant.':'Votre demande a bien été enregistrée. Après validation par le comité, votre compte conducteur sera créé et vous pourrez vous connecter avec cette adresse e-mail et le mot de passe choisi.':'Votre inscription a bien été enregistrée et sera examinée par le comité.'});
}));
app.get('/api/admin/registrations',auth,requireRole('admin'),asyncRoute(async(req,res)=>{
 const status=['pending','approved','rejected','archived','cancelled','expired'].includes(req.query.status)?req.query.status:'pending';
 const filter=status==='cancelled'?'cancelled_at IS NOT NULL'
  :status==='expired'?"role='passenger' AND status IN ('pending','approved') AND cancelled_at IS NULL AND created_at<datetime('now','-7 days')"
  :"status=? AND cancelled_at IS NULL AND (role!='passenger' OR status IN ('rejected','archived') OR created_at>=datetime('now','-7 days'))";
 const registrations=await query(`SELECT public_id AS id,role,name,email,phone,area,availability,seats,status,created_at AS createdAt,cancelled_at AS cancelledAt
  FROM registrations WHERE ${filter} ORDER BY created_at DESC`,['cancelled','expired'].includes(status)?[]:[status]);
 res.json({registrations});
}));
app.patch('/api/admin/registrations/:id',auth,requireRole('admin'),asyncRoute(async(req,res)=>{
 const status=req.body?.status;if(!['approved','rejected','archived','pending'].includes(status))return res.status(400).json({error:'Statut invalide.'});
 const tx=await db.transaction('write');
 try{
  const registration=await tx.execute({sql:'SELECT id,public_id,role,name,email,phone,password_hash,user_id,area,availability,seats,status,created_at AS createdAt,cancelled_at AS cancelledAt FROM registrations WHERE public_id=?',args:[req.params.id]});
  const row=registration.rows[0];if(!row){await tx.rollback();return res.status(404).json({error:'Inscription introuvable.'});}
  if(row.cancelledAt){await tx.rollback();return res.status(409).json({error:'Cette inscription a été annulée par le passager.'});}
  if(row.role==='passenger'&&status==='approved'&&new Date(row.createdAt)<new Date(Date.now()-7*24*60*60*1000)){await tx.rollback();return res.status(409).json({error:'Cette demande passager a expiré après 7 jours.'});}
  let userId=row.user_id,createdAccount=false;
  if(status==='approved'&&row.role==='driver'&&userId){
   const linkedUser=await tx.execute({sql:'SELECT id FROM users WHERE id=?',args:[userId]});
   if(!linkedUser.rows.length){await tx.rollback();return res.status(409).json({error:'Le compte associé à cette demande est introuvable.'});}
   await tx.execute({sql:"UPDATE users SET role=CASE WHEN role='member' THEN 'driver' ELSE role END WHERE id=?",args:[userId]});
   createdAccount=true;
  }
  if(status==='approved'&&row.role==='driver'&&!userId&&row.email){
   if(!row.password_hash){await tx.rollback();return res.status(409).json({error:'Cette ancienne demande ne contient pas les informations nécessaires à la création du compte. Demandez au conducteur de soumettre une nouvelle inscription.'});}
   const existing=await tx.execute({sql:'SELECT id FROM users WHERE email=?',args:[row.email]});
   if(existing.rows.length){await tx.rollback();return res.status(409).json({error:'Un compte existe déjà avec cette adresse. Pour éviter toute prise de contrôle, attribuez le profil conducteur depuis la gestion des comptes après vérification du titulaire.'});}
   const created=await tx.execute({sql:"INSERT INTO users(name,email,phone,password_hash,role) VALUES(?,?,?,?, 'driver')",args:[row.name,row.email,row.phone,row.password_hash]});
   userId=created.lastInsertRowid;createdAccount=true;
  }
  if(status==='approved'&&row.role==='driver'&&userId){
   await tx.execute({sql:'INSERT OR IGNORE INTO rides(driver_id,registration_id,area,availability,seats_total) VALUES(?,?,?,?,?)',args:[userId,row.id,row.area,row.availability,row.seats]});
  }
  await tx.execute({sql:"UPDATE registrations SET status=?,reviewed_at=datetime('now'),user_id=?,password_hash=CASE WHEN ? IN ('approved','rejected','archived') THEN NULL ELSE password_hash END WHERE public_id=?",args:[status,userId,status,req.params.id]});
  await tx.commit();
  res.json({message:createdAccount?row.user_id?'Inscription validée et reliée au compte existant.':'Inscription validée et compte conducteur créé.':'Statut mis à jour.'});
 }catch(error){await tx.rollback();throw error;}
}));
app.get('/api/admin/users',auth,requireRole('admin'),asyncRoute(async(req,res)=>res.json({users:await query('SELECT id,name,email,phone,role,active,created_at AS createdAt FROM users ORDER BY created_at DESC')})));
app.patch('/api/admin/users/:id',auth,requireRole('admin'),asyncRoute(async(req,res)=>{const role=req.body?.role,active=req.body?.active;if(role!==undefined&&!['member','driver','admin'].includes(role))return res.status(400).json({error:'Profil invalide.'});if(active!==undefined&&typeof active!=='boolean')return res.status(400).json({error:'État invalide.'});if(Number(req.params.id)===Number(req.user.id)&&active===false)return res.status(400).json({error:'Vous ne pouvez pas désactiver votre propre compte.'});const result=await run('UPDATE users SET role=COALESCE(?,role),active=COALESCE(?,active) WHERE id=?',[role??null,active===undefined?null:Number(active),Number(req.params.id)]);if(!Number(result.rowsAffected))return res.status(404).json({error:'Compte introuvable.'});res.json({message:'Compte mis à jour.'});}));
app.get('/api/health',asyncRoute(async(req,res)=>{await one('SELECT 1 AS ok');res.json({ok:true,database:'connected'});}));
app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:'Une erreur interne est survenue.'});});
if(require.main===module){app.listen(PORT,()=>console.log(`Covoiturage ICC Angers disponible sur http://localhost:${PORT}`));}
module.exports={app,ready};
