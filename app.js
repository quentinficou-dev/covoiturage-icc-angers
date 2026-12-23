const rideList = document.querySelector('#rideList');
const rideSearch = document.querySelector('#rideSearch');
const rideStatus = document.querySelector('#rideStatus');
let publishedRides = [];
let hasLoadedRides = false;
let ridesRequest = null;
function renderRides(){
  const query = rideSearch.value.trim().toLocaleLowerCase('fr');
  const rides = publishedRides.filter(ride => ride.area.toLocaleLowerCase('fr').includes(query));
  rideList.innerHTML = '';
  if(!rides.length){
    rideList.innerHTML=`<div class="empty-state">${query?'Aucun trajet ne correspond à votre recherche.':"Nous n'avons trouvé aucun trajet disponible pour le moment. Nous vous invitons à réessayer un peu plus tard."}</div>`;
    return;
  }
  rides.forEach(ride=>{
    const card=document.createElement('article');card.className='ride-card';
    const top=document.createElement('div');top.className='ride-card-top';
    const tag=document.createElement('span');tag.className='ride-tag';tag.textContent='Places proposées';
    const occasion=document.createElement('span');occasion.className='ride-day';occasion.textContent=ride.availability;
    top.append(tag,occasion);
    const area=document.createElement('h3');area.textContent=ride.area;
    const destination=document.createElement('p');destination.textContent=`Destination : ${ride.destination}`;
    const detail=document.createElement('div');detail.className='ride-detail';
    const departure=document.createElement('span');const time=document.createElement('b');time.textContent=ride.departureTime||'Horaire à convenir';departure.append(time);
    const seats=document.createElement('span');const count=Number(ride.seatsAvailable);seats.textContent=`${count} place${count===1?'':'s'} disponible${count===1?'':'s'}`;
    detail.append(departure,seats);
    card.append(top,area,destination,detail);
    rideList.appendChild(card);
  });
}
async function loadRides(){
  if(ridesRequest)return ridesRequest;
  ridesRequest=(async()=>{
    rideList.setAttribute('aria-busy','true');
    try{
      const response=await fetch('/api/rides',{cache:'no-store'});
      if(!response.ok)throw new Error(`Erreur ${response.status}`);
      const data=await response.json();
      if(!Array.isArray(data.rides))throw new Error('Réponse invalide du serveur.');
      publishedRides=data.rides;
      hasLoadedRides=true;
      renderRides();
      rideStatus.textContent='';
    }catch(error){
      console.error('Impossible de charger les trajets :',error);
      if(!hasLoadedRides)rideList.innerHTML='<div class="empty-state">Impossible de charger les trajets pour le moment. Veuillez réessayer plus tard.</div>';
      rideStatus.textContent='La liste des trajets n’a pas pu être actualisée. Nouvelle tentative automatique en cours.';
    }finally{
      rideList.setAttribute('aria-busy','false');
      ridesRequest=null;
    }
  })();
  return ridesRequest;
}
rideSearch.addEventListener('input',renderRides);
loadRides();
window.setInterval(()=>{if(document.visibilityState==='visible')loadRides();},15000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')loadRides();});

const menuToggle=document.querySelector('#menuToggle');
const mainNav=document.querySelector('#mainNav');
menuToggle.addEventListener('click',()=>{const open=menuToggle.getAttribute('aria-expanded')!=='true';menuToggle.setAttribute('aria-expanded',String(open));menuToggle.setAttribute('aria-label',open?'Fermer le menu':'Ouvrir le menu');mainNav.classList.toggle('open',open);});
mainNav.querySelectorAll('a').forEach(link=>link.addEventListener('click',()=>{mainNav.classList.remove('open');menuToggle.setAttribute('aria-expanded','false');menuToggle.setAttribute('aria-label','Ouvrir le menu');}));

const roleInputs=[...document.querySelectorAll('input[name="role"]')];
const driverFields=document.querySelector('#driverFields');
const seatsInput=document.querySelector('select[name="seats"]');
const passwordInput=document.querySelector('input[name="password"]');
const form=document.querySelector('#signupForm');
const result=document.querySelector('#formResult');
const emailField=document.querySelector('#signupEmailField');
const emailInput=document.querySelector('input[name="email"]');
const passwordField=document.querySelector('#signupPasswordField');
const submitButton=form.querySelector('button[type="submit"]');
const accountNotice=document.querySelector('#driverAccountNotice');
const connectionStatus=document.querySelector('#headerConnectionStatus');
let signedInUser=null;
submitButton.disabled=true;
function showError(name,message){const field=form.elements[name];const error=form.querySelector(`[data-error="${name}"]`);if(field&&field.setAttribute)field.setAttribute('aria-invalid',message?'true':'false');if(error)error.textContent=message;}
function updateRoleFields(){
  const isDriver=form.querySelector('input[name="role"]:checked')?.value==='driver';
  driverFields.hidden=!isDriver;
  seatsInput.required=isDriver;
  passwordField.hidden=!isDriver||Boolean(signedInUser);
  passwordInput.required=isDriver&&!signedInUser;
  if(!isDriver){seatsInput.value='';passwordInput.value='';showError('password','');}
}
roleInputs.forEach(input=>input.addEventListener('change',updateRoleFields));
if(new URLSearchParams(location.search).get('demandeConducteur')==='1'){
  const driverOption=form.querySelector('input[name="role"][value="driver"]');
  driverOption.checked=true;
  updateRoleFields();
  result.textContent='Votre compte est créé. Complétez et envoyez cette demande conducteur ; le profil sera activé après validation du comité.';
  result.hidden=false;
}
fetch('/api/auth/me',{cache:'no-store'})
  .then(async response=>{
    if(response.status===401)return null;
    if(!response.ok)throw new Error('Impossible de vérifier votre connexion.');
    return (await response.json()).user;
  })
  .then(user=>{
    signedInUser=user;
    emailField.hidden=Boolean(user);
    emailInput.required=!user;
    if(user){
      emailInput.value=user.email;
      connectionStatus.hidden=false;
      form.classList.add('is-connected');
      driverFields.classList.add('is-connected');
    }
    accountNotice.textContent=user?'Votre demande sera reliée à votre compte. Le rôle conducteur sera attribué après validation du comité.':'Votre compte conducteur sera créé et activé après validation de votre inscription par le comité.';
    updateRoleFields();
    submitButton.disabled=false;
  })
  .catch(error=>{
    console.error('Échec de la vérification de session :',error);
    result.textContent=error.message;
    result.hidden=false;
    submitButton.disabled=true;
  });
form.addEventListener('submit',event=>{
  event.preventDefault();
  const data=new FormData(form);let valid=true;
  const role=data.get('role');
  const email=signedInUser?signedInUser.email:String(data.get('email')||'').trim();
  const password=String(data.get('password')||'');
  const checks={role:role?'':'Choisissez votre type de participation.',name:String(data.get('name')||'').trim()?'':'Veuillez saisir votre nom et prénom.',email:signedInUser||(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)&&email.length<=190)?'':'Saisissez une adresse e-mail valide.',phone:/^[+()\d .-]{8,20}$/.test(String(data.get('phone')||'').trim())?'':'Saisissez un numéro de téléphone valide.',area:String(data.get('area')||'').trim()?'':'Indiquez votre quartier.',availability:data.get('availability')?'':'Choisissez une disponibilité.',seats:role!=='driver'||data.get('seats')?'':'Indiquez le nombre de places disponibles.',password:role!=='driver'||signedInUser||(password.length>=10&&password.length<=100)?'':'Le mot de passe doit contenir entre 10 et 100 caractères.',rules:data.get('rules')?'':'Vous devez accepter les règles pour continuer.'};
  Object.entries(checks).forEach(([name,message])=>{showError(name,message);if(message)valid=false;});
  if(!valid){const first=form.querySelector('[aria-invalid="true"]')||form.querySelector('[data-error="role"]');if(first&&first.focus)first.focus();return;}
  const payload={role,name:String(data.get('name')).trim(),email,phone:String(data.get('phone')).trim(),area:String(data.get('area')).trim(),availability:data.get('availability'),seats:role==='driver'?Number(data.get('seats')):null,password:role==='driver'&&!signedInUser?password:undefined,rules:data.get('rules')==='on'};
  submitButton.disabled=true;
  result.hidden=true;
  fetch('/api/registrations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
    .then(async response=>{const body=await response.json();if(!response.ok)throw new Error(body.error||'Impossible d’enregistrer votre inscription.');return body;})
    .then(body=>{result.textContent=body.message;result.hidden=false;result.focus();form.reset();if(signedInUser)emailInput.value=signedInUser.email;updateRoleFields();Object.keys(checks).forEach(name=>showError(name,''));})
    .catch(error=>{console.error('Échec de l’envoi de l’inscription :',error);result.textContent=error instanceof TypeError?'Impossible de contacter le serveur. Vérifiez votre connexion puis réessayez.':error.message;result.hidden=false;result.focus();})
    .finally(()=>{submitButton.disabled=false;});
});
form.querySelectorAll('input,select').forEach(field=>['input','change'].forEach(eventName=>field.addEventListener(eventName,()=>{if(field.name)showError(field.name,'');})));
document.querySelector('#year').textContent=new Date().getFullYear();
