const sampleRides = [
  {type:'driver', area:'Belle-Beille', day:'Dimanche', time:'09:15', detail:'2 places disponibles', note:'Départ à proximité du campus'},
  {type:'passenger', area:'Monplaisir', day:'Dimanche', time:'À convenir', detail:'1 personne', note:'Recherche un trajet pour le culte'},
  {type:'driver', area:'Lac de Maine', day:'Dimanche', time:'09:30', detail:'3 places disponibles', note:'Point de rendez-vous à définir'},
  {type:'passenger', area:'Saint-Serge', day:'Réunion', time:'18:30', detail:'1 personne', note:'Disponible en semaine'},
  {type:'driver', area:'La Roseraie', day:'Dimanche', time:'09:00', detail:'1 place disponible', note:'Trajet direct vers l’église'}
];
let activeFilter = 'all';
const rideList = document.querySelector('#rideList');
const rideSearch = document.querySelector('#rideSearch');
function renderRides(){
  const query = rideSearch.value.trim().toLocaleLowerCase('fr');
  const rides = sampleRides.filter(ride => (activeFilter === 'all' || ride.type === activeFilter) && ride.area.toLocaleLowerCase('fr').includes(query));
  rideList.innerHTML = '';
  if(!rides.length){rideList.innerHTML='<div class="empty-state">Aucun trajet de démonstration ne correspond à votre recherche.</div>';return;}
  rides.forEach(ride=>{
    const card=document.createElement('article');card.className='ride-card';
    const tag=ride.type==='driver'?'Places proposées':'Trajet recherché';
    card.innerHTML=`<div class="ride-card-top"><span class="ride-tag ${ride.type==='passenger'?'passenger':''}">${tag}</span><span class="ride-day">${ride.day}</span></div><h3>${ride.area}</h3><p>${ride.note}</p><div class="ride-detail"><span><b>${ride.time}</b></span><span>${ride.detail}</span></div>`;
    rideList.appendChild(card);
  });
}
document.querySelectorAll('.filter-button').forEach(button=>button.addEventListener('click',()=>{
  activeFilter=button.dataset.filter;
  document.querySelectorAll('.filter-button').forEach(item=>{const selected=item===button;item.classList.toggle('active',selected);item.setAttribute('aria-pressed',String(selected));});
  renderRides();
}));
rideSearch.addEventListener('input',renderRides);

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
  const roleText=role==='driver'?'conducteur':'passager';
  result.innerHTML=`<strong>Votre inscription est prête à être transmise.</strong><br>Profil : ${roleText}. Cette maquette ne transmet aucune donnée au comité et ne sauvegarde pas votre formulaire. Pour une inscription réelle, contactez le comité de coordination par le canal officiel de l’église.`;
  result.hidden=false;result.focus();
});
form.querySelectorAll('input,select').forEach(field=>field.addEventListener('input',()=>{if(field.name)showError(field.name,'');}));
document.querySelector('#year').textContent=new Date().getFullYear();
renderRides();
