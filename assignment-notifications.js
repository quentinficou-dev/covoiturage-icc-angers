const assignmentNotice = document.querySelector('#dashboardMessage');

async function fetchAssignmentData(path) {
  const response = await fetch(path, { cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Impossible de vérifier les demandes.');
  return body;
}

function showAssignmentNotice(message) {
  assignmentNotice.textContent = message;
}

let passengerRequestState = null;
let driverRequestState = null;

async function checkAssignmentChanges(user, notify = true) {
  const tasks = [fetchAssignmentData('/api/account/passenger-requests')];
  if (user.role === 'driver') tasks.push(fetchAssignmentData('/api/passenger-requests'));
  const [passengerData, driverData] = await Promise.all(tasks);
  const changes = [];

  const nextPassengerState = new Map(passengerData.requests.map(request => [request.id, request]));
  if (passengerRequestState) {
    for (const request of nextPassengerState.values()) {
      const previous = passengerRequestState.get(request.id);
      if (!previous || !['pending', 'approved'].includes(request.status)) continue;
      const wasAssigned = Boolean(previous.assignedAt || previous.driverName);
      const isAssigned = Boolean(request.assignedAt || request.driverName);
      if (!wasAssigned && isAssigned) {
        changes.push(`Votre demande passager a été prise en charge par ${request.driverName || 'un conducteur'}.`);
      } else if (wasAssigned && !isAssigned) {
        changes.push('La prise en charge de votre demande a été annulée. Elle est de nouveau proposée aux conducteurs.');
      }
    }
  }
  passengerRequestState = nextPassengerState;

  if (driverData) {
    const nextDriverState = new Map(driverData.requests.map(request => [request.id, request]));
    if (driverRequestState) {
      for (const [id, previous] of driverRequestState) {
        const current = nextDriverState.get(id);
        const wasAssigned = Number(previous.assignedDriverId) === Number(user.id);
        if (!current) {
          if (!wasAssigned) changes.push('Une demande passager n’est plus disponible; la liste a été mise à jour.');
        } else if (wasAssigned && !Number(current.assignedDriverId)) {
          changes.push('Une demande est de nouveau disponible à la prise en charge.');
        } else if (!wasAssigned && Number(current.assignedDriverId) === Number(user.id)) {
          changes.push(`Vous avez pris en charge la demande de ${current.name}.`);
        }
      }
      for (const [id, current] of nextDriverState) {
        if (!driverRequestState.has(id) && !Number(current.assignedDriverId)) {
          changes.push('Une nouvelle demande passager est disponible.');
        }
      }
    }
    driverRequestState = nextDriverState;
  }

  if (!notify || !changes.length) return;
  showAssignmentNotice([...new Set(changes)].join(' '));
  const refreshes = [window.loadPassengerApplications()];
  if (user.role === 'driver') refreshes.push(window.loadPassengerRequests(), window.loadSummary(), window.loadPublic());
  await Promise.all(refreshes);
}

async function initializeAssignmentNotifications() {
  try {
    const { user } = await fetchAssignmentData('/api/auth/me');
    await checkAssignmentChanges(user, false);
    window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      checkAssignmentChanges(user).catch(error => {
        console.error('Échec de la vérification des prises en charge :', error);
        showAssignmentNotice(error.message);
      });
    }, 30000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        checkAssignmentChanges(user).catch(error => {
          console.error('Échec de la vérification des prises en charge :', error);
          showAssignmentNotice(error.message);
        });
      }
    });
  } catch (error) {
    if (error.message !== 'Veuillez vous connecter.' && error.message !== 'Session expirée. Reconnectez-vous.') {
      console.error('Impossible d’initialiser les notifications de prise en charge :', error);
      showAssignmentNotice(error.message);
    }
  }
}

initializeAssignmentNotifications();
