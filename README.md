# Covoiturage fraternel — ICC Angers

Application web responsive avec HTML/CSS/JavaScript, API Node.js/Express et base SQLite.

## Prérequis
- Node.js 20 ou supérieur
- npm

## Installation locale
1. Décompresser l’archive.
2. Ouvrir un terminal dans `covoiturage-icc-angers`.
3. Exécuter `npm install`.
4. Copier `.env.example` vers `.env` puis remplacer impérativement `ADMIN_PASSWORD` par un mot de passe unique et robuste. Définir aussi une adresse `ADMIN_EMAIL` réellement contrôlée.
5. Exécuter `npm start`.
6. Ouvrir `http://localhost:3000`.

Le premier compte administrateur est créé au démarrage si `ADMIN_EMAIL` et `ADMIN_PASSWORD` sont définis. Le mot de passe n’est pas stocké en clair : bcrypt est utilisé. La base `data/covoiturage.sqlite` est créée automatiquement.

## Accès
- Site public : `/`
- Connexion / création de compte : `/connexion.html`
- Espace membre / conducteur / administration : `/espace.html`

## Profils
- **Membre** : consulte les trajets, réserve une place et peut la libérer tant que le trajet est ouvert.
- **Conducteur** : après validation initiale de son inscription, publie et modifie ses trajets sans nouvelle validation, les ferme temporairement ou les annule avec un motif privé visible uniquement du conducteur et de l’administrateur ; accepte ou refuse les demandes reçues et peut annuler une prise en charge pour remettre la demande à disposition des autres conducteurs.
- **Administrateur** : toutes les fonctions conducteur, gestion des comptes et modération des inscriptions historiques.

Les comptes créés depuis la page de connexion reçoivent le profil `member`. Choisir le profil Passager crée le compte mais ne soumet pas de demande de trajet : le passager doit aussi envoyer le formulaire de demande sur la page d’accueil pour être proposé aux conducteurs. Une demande de conducteur devient un compte `driver` uniquement après validation par un administrateur : les visiteurs non connectés choisissent leur mot de passe lors de la demande, tandis que les utilisateurs connectés rattachent la demande à leur compte existant. Le mot de passe et l’adresse e-mail sont masqués dans le formulaire pour les utilisateurs connectés. Ne jamais permettre l’auto-attribution d’un rôle privilégié.

## Modèle de données
- `users` : comptes et profils
- `sessions` : sessions opaques stockées sous forme de hash
- `rides` : propositions de trajets
- `bookings` : demandes de places
- `registrations` : inscriptions publiques modérées par le comité. Pour les demandes conducteur, l’e-mail et le hash du mot de passe sont conservés jusqu’à validation ; le compte conducteur est alors créé et lié à la demande.

## Sécurité et confidentialité
- Cookies de session `HttpOnly` et `SameSite=Strict`, `Secure` en production.
- Mots de passe hachés avec bcrypt (coût 12).
- Requêtes SQLite paramétrées, contraintes et clés étrangères.
- Limitation de débit sur l’API.
- Coordonnées masquées dans la liste publique des trajets.
- Les coordonnées des passagers ne sont affichées qu’au conducteur dans l’espace authentifié, pour traiter les demandes.
- Les motifs d’annulation ne sont exposés qu’au conducteur concerné et aux administrateurs.
- Les demandes de place actives (en attente ou acceptées) occupent une place jusqu’à leur annulation par le passager ou l’annulation du trajet.
- Les demandes d’inscription passager expirent après sept jours ; elles ne sont alors plus proposées aux conducteurs et ne consomment plus de place.
- Les demandes de place en attente ou acceptées datant d’avant le lundi de la semaine en cours (heure de Paris) sont annulées au premier appel à l’API après ce changement de semaine. Les passagers doivent réserver à nouveau ; les trajets restent ouverts.
- L’espace personnel vérifie périodiquement les changements de prise en charge et annonce les nouvelles prises en charge ou disponibilités aux passagers et conducteurs lorsque leur session est ouverte.

Avant une mise en production : activer HTTPS, `NODE_ENV=production`, définir un mot de passe administrateur fort, organiser les sauvegardes chiffrées de SQLite, définir une durée de conservation/suppression des données et vérifier les obligations RGPD et d’assurance avec les responsables compétents. Ajouter une protection CSRF adaptée si l’API est exposée à d’autres origines ou si la politique de cookies évolue. L’application est destinée à être servie depuis une seule origine.

## Sauvegarde SQLite
Arrêter le serveur puis copier `data/covoiturage.sqlite` vers un emplacement de sauvegarde protégé. Ne pas publier ce fichier : il contient des données personnelles.
