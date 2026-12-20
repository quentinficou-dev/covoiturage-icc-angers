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
- **Membre** : consulte les trajets et demande une place.
- **Conducteur** : publie et ferme ses trajets, accepte ou refuse les demandes reçues.
- **Administrateur** : toutes les fonctions conducteur, gestion des comptes et modération des inscriptions historiques.

Les nouveaux comptes sont créés avec le profil `member`. Seul un administrateur peut attribuer le profil `driver` ou `admin`. Ne jamais permettre l’auto-attribution d’un rôle privilégié.

## Modèle de données
- `users` : comptes et profils
- `sessions` : sessions opaques stockées sous forme de hash
- `rides` : propositions de trajets
- `bookings` : demandes de places
- `registrations` : inscriptions au formulaire initial, modérées par le comité

## Sécurité et confidentialité
- Cookies de session `HttpOnly` et `SameSite=Strict`, `Secure` en production.
- Mots de passe hachés avec bcrypt (coût 12).
- Requêtes SQLite paramétrées, contraintes et clés étrangères.
- Limitation de débit sur l’API.
- Coordonnées masquées dans la liste publique des trajets.
- Les coordonnées des passagers ne sont affichées qu’au conducteur dans l’espace authentifié, pour traiter les demandes.

Avant une mise en production : activer HTTPS, `NODE_ENV=production`, définir un mot de passe administrateur fort, organiser les sauvegardes chiffrées de SQLite, définir une durée de conservation/suppression des données et vérifier les obligations RGPD et d’assurance avec les responsables compétents. Ajouter une protection CSRF adaptée si l’API est exposée à d’autres origines ou si la politique de cookies évolue. L’application est destinée à être servie depuis une seule origine.

## Sauvegarde SQLite
Arrêter le serveur puis copier `data/covoiturage.sqlite` vers un emplacement de sauvegarde protégé. Ne pas publier ce fichier : il contient des données personnelles.
