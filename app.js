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
roleInputs.forEach(input=>input.addEventListener('change',()=>{const isDriver=input.value==='driver'&&input.checked;driverFields.hidden=!isDriver;seatsInput.required=isDriver;if(!isDriver)seatsInput.value='';}));
const form=document.querySelector('#signupForm');
const result=document.querySelector('#formResult');
function showError(name,message){const field=form.elements[name];const error=form.querySelector(`[data-error="${name}"]`);if(field&&field.setAttribute)field.setAttribute('aria-invalid',message?'true':'false');if(error)error.textContent=message;}
form.addEventListener('submit',event=>{
  event.preventDefault();
  const data=new FormData(form);let valid=true;
  const role=data.get('role');
  const checks={role:role?'':'Choisissez votre type de participation.',name:String(data.get('name')||'').trim()?'':'Veuillez saisir votre nom et prénom.',phone:/^[+()\d .-]{8,20}$/.test(String(data.get('phone')||'').trim())?'':'Saisissez un numéro de téléphone valide.',area:String(data.get('area')||'').trim()?'':'Indiquez votre quartier.',availability:data.get('availability')?'':'Choisissez une disponibilité.',seats:role!=='driver'||data.get('seats')?'':'Indiquez le nombre de places disponibles.',rules:data.get('rules')?'':'Vous devez accepter les règles pour continuer.'};
  Object.entries(checks).forEach(([name,message])=>{showError(name,message);if(message)valid=false;});
  if(!valid){const first=form.querySelector('[aria-invalid="true"]')||form.querySelector('[data-error="role"]');if(first&&first.focus)first.focus();return;}
  const button=form.querySelector('button[type="submit"]');
  const payload={role,name:String(data.get('name')).trim(),phone:String(data.get('phone')).trim(),area:String(data.get('area')).trim(),availability:data.get('availability'),seats:role==='driver'?Number(data.get('seats')):null,rules:data.get('rules')==='on'};
  button.disabled=true;
  result.hidden=true;
  fetch('/api/registrations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
    .then(async response=>{const body=await response.json();if(!response.ok)throw new Error(body.error||'Impossible d’enregistrer votre inscription.');return body;})
    .then(body=>{result.textContent=body.message;result.hidden=false;result.focus();form.reset();driverFields.hidden=true;seatsInput.required=false;Object.keys(checks).forEach(name=>showError(name,''));})
    .catch(error=>{console.error('Échec de l’envoi de l’inscription :',error);result.textContent=error instanceof TypeError?'Impossible de contacter le serveur. Vérifiez votre connexion puis réessayez.':error.message;result.hidden=false;result.focus();})
    .finally(()=>{button.disabled=false;});
});
form.querySelectorAll('input,select').forEach(field=>['input','change'].forEach(eventName=>field.addEventListener(eventName,()=>{if(field.name)showError(field.name,'');})));
document.querySelector('#year').textContent=new Date().getFullYear();
