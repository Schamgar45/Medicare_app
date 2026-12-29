# MediCare Connect — API Django

API REST de gestion d'un centre médical : patients, rendez-vous, consultations, ordonnances,
laboratoire, pharmacie, facturation, notifications et tableau de bord.

- **Framework** : Django 6 + Django REST Framework
- **Base de données** : SQLite en développement (`db.sqlite3`), PostgreSQL en production
- **Auth** : JWT par e-mail, accès 15 min, refresh 7 jours et révocation au logout
- **Docs interactives** : `/api/docs/` (Swagger UI) et `/api/schema/` (OpenAPI)
- **Langue / fuseau** : `fr`, `Africa/Bujumbura`

Les jetons d'accès sont invalidés immédiatement après un changement de mot de passe; les jetons
refresh correspondants ne peuvent plus renouveler la session. Le front conserve les jetons dans
`localStorage` : la session survit à la fermeture du navigateur jusqu'à l'expiration du refresh
token (7 jours) ou à la déconnexion explicite.

> Le détail des changements d'API destinés au front est dans [`../BACKEND_CHANGES.md`](../BACKEND_CHANGES.md).

## Prérequis

- **Python 3.12** ([python.org](https://www.python.org/downloads/))
- PostgreSQL uniquement si `USE_POSTGRES=true`

## Installation

Toutes les commandes se lancent depuis `backend/` :

```bash
cd backend

python -m venv .venv
.venv\Scripts\activate            # Linux/Mac : source .venv/bin/activate
pip install -r requirements.txt

copy .env.example .env            # Linux/Mac : cp .env.example .env
python manage.py migrate
python manage.py createsuperuser  # le compte reçoit automatiquement le rôle ADMIN
python manage.py runserver
```

L'API répond sur <http://127.0.0.1:8000/api/> et Swagger sur <http://127.0.0.1:8000/api/docs/>.

## Configuration (`.env`)

| Variable | Défaut | Rôle |
|---|---|---|
| `DJANGO_SECRET_KEY` | clé de dev | **obligatoire** si `DJANGO_DEBUG=false` |
| `DJANGO_DEBUG` | `true` | `false` en production |
| `DJANGO_ALLOWED_HOSTS` | `localhost,127.0.0.1,...` | hôtes servis, séparés par des virgules |
| `CORS_ALLOWED_ORIGINS` | `localhost:5173`, `127.0.0.1:5173`, `localhost:5174`, `127.0.0.1:5174`, `localhost:3000` | origines du front autorisées |
| `DATABASE_URL` | vide | URI PostgreSQL complète (ex. URI de connexion Supabase); active PostgreSQL si renseignée |
| `USE_POSTGRES` | `false` | `true` pour utiliser PostgreSQL avec les variables `DB_*` |
| `DB_NAME` `DB_USER` `DB_PASSWORD` `DB_HOST` | — | requis si `USE_POSTGRES=true` et `DATABASE_URL` vide |
| `DB_PORT` | `5432` | port PostgreSQL |
| `DJANGO_DB_CONN_MAX_AGE` | `60` en production, `0` en développement | durée de réutilisation des connexions PostgreSQL (secondes); baisse-la si le pool de connexions est limité |
| `DJANGO_SLOW_REQUEST_MS` | `1000` | durée au-delà de laquelle une requête lente est journalisée (sans URL complète ni données métier) |
| `RESEND_API_KEY` | vide | clé API Resend (alternative à SMTP); nécessite un domaine vérifié |
| `DEFAULT_FROM_EMAIL` | `EMAIL_HOST_USER` puis `onboarding@resend.dev` | adresse expéditrice; obligatoire en production |
| `EMAIL_BACKEND` | console en DEBUG, SMTP en production | backend Django utilisé quand `RESEND_API_KEY` est vide |
| `EMAIL_HOST` `EMAIL_PORT` | `587` | serveur SMTP (ex. `smtp.gmail.com`, `smtp-brevo.com`) |
| `EMAIL_HOST_USER` `EMAIL_HOST_PASSWORD` | — | identifiants SMTP; requis en production si Resend n'est pas utilisé |
| `EMAIL_USE_TLS` `EMAIL_USE_SSL` | `true` / `false` | chiffrement SMTP (ne pas activer les deux) |
| `EMAIL_TIMEOUT` | `30` | délai d'envoi SMTP (secondes) |
| `PASSWORD_RESET_URL` | `http://localhost:5173/reset-password` | page du front qui reçoit le lien de réinitialisation |
| `DJANGO_SECURE_SSL_REDIRECT` | `true` hors DEBUG | redirige les requêtes HTTP vers HTTPS |
| `DJANGO_SESSION_COOKIE_SECURE` `DJANGO_CSRF_COOKIE_SECURE` | `true` hors DEBUG | cookies transmis uniquement en HTTPS |
| `DJANGO_SECURE_HSTS_SECONDS` | `31536000` hors DEBUG | durée HSTS; ne pas activer avant que HTTPS fonctionne partout |
| `DJANGO_BEHIND_HTTPS_PROXY` | `false` | `true` si le reverse proxy fixe `X-Forwarded-Proto` |

En production, définis aussi explicitement `DJANGO_SECRET_KEY` (au moins 50 caractères aléatoires), `DJANGO_ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS`, `DATABASE_URL` ou `USE_POSTGRES=true` avec les paramètres PostgreSQL, `DEFAULT_FROM_EMAIL` et `PASSWORD_RESET_URL` en HTTPS. Pour l'envoi d'e-mails, configure **soit** `RESEND_API_KEY` + un expéditeur vérifié, **soit** `EMAIL_HOST`, `EMAIL_HOST_USER` et `EMAIL_HOST_PASSWORD` (SMTP gratuit, sans domaine à vérifier). L'application refuse de démarrer si aucun des deux n'est configuré.

Si les deux transports sont configurés, **SMTP est prioritaire** : inutile de supprimer une ancienne clé Resend, renseigner les variables SMTP suffit.

Un site hébergé sur `*.vercel.app` ne peut pas être vérifié comme domaine d'expédition Resend : c'est normal, l'URL Vercel sert uniquement dans `PASSWORD_RESET_URL`. Le domaine du `from` est indépendant et peut venir d'un compte Gmail/Brevo gratuit.

### Déployer le backend sur Render

Le fichier [`../render.yaml`](../render.yaml) configure le service Render (Python 3.12,
Gunicorn, migrations au démarrage, fichiers statiques servis par WhiteNoise et vérification
`/health`). Dans Render, crée un **Blueprint** depuis le dépôt GitHub et renseigne les variables
secrètes demandées :

- `DATABASE_URL` : URI PostgreSQL Supabase (ne pas la mettre dans Git).
- `CORS_ALLOWED_ORIGINS` : URL exacte du site Vercel, par exemple `https://mon-site.vercel.app`.
- `DEFAULT_FROM_EMAIL` et `PASSWORD_RESET_URL` : expéditeur et URL HTTPS de réinitialisation du front.
- Pour le transport : soit `RESEND_API_KEY`, soit `EMAIL_HOST`, `EMAIL_HOST_USER` et
  `EMAIL_HOST_PASSWORD` (SMTP). Une ancienne variable `RESEND_API_KEY` peut rester : les
  identifiants SMTP priment dessus.

Render génère `DJANGO_SECRET_KEY`; le nom d’hôte Render est ajouté automatiquement aux hôtes
autorisés. Après le premier déploiement, définis `VITE_API_URL` dans les variables Vercel sur
l’URL publique Render (sans slash final), puis redéploie le front.

Le stockage local du service Render gratuit est éphémère. Pour conserver les avatars, configure
Supabase Storage avec un bucket privé `avatars`, puis ajoute dans Render les variables
`SUPABASE_S3_ENDPOINT_URL`, `SUPABASE_S3_REGION`, `SUPABASE_S3_ACCESS_KEY_ID`,
`SUPABASE_S3_SECRET_ACCESS_KEY`. Génère les clés S3 dans
Supabase Storage → Configuration → S3; elles donnent un accès serveur étendu et ne doivent
jamais être exposées au frontend ou commitées.

### Utiliser Supabase

1. Dans le tableau de bord Supabase, ouvre **Connect** et copie l'URI PostgreSQL
   (le pooler de session est conseillé si le réseau de l'hébergeur ne prend pas en charge IPv6).
2. Colle cette URI dans `DATABASE_URL` dans `backend/.env`. Elle contient un mot de passe :
   ne la partage pas et ne la commite jamais. La connexion exige SSL.
3. Depuis `backend/`, lance `python manage.py migrate` pour créer les tables de l'application
   dans le projet Supabase, puis `python manage.py createsuperuser` pour créer le premier compte.

Cette configuration utilise la base PostgreSQL de Supabase avec l'authentification Django ;
elle n'utilise pas Supabase Auth. Les données existantes dans `db.sqlite3` ne sont pas copiées
par `migrate` : cette commande crée uniquement le schéma.

## Tests

```bash
python manage.py test                    # suite backend complète
python manage.py test users              # une app
python manage.py test users.test_rbac    # un module
```

Les tests couvrent l'authentification (login par email, verrouillage après 5 échecs, logout),
la matrice de permissions par rôle, le cloisonnement des données par médecin, le cycle
laboratoire, la facturation et le tableau de bord.

## Régénérer le schéma OpenAPI

Après toute modification de l'API :

```bash
python manage.py spectacular --file schema.yaml --validate
cd ../frontend
npm run api:types
```

La CI régénère et compare le schéma et les types TypeScript à chaque changement d'API.

## Disponibilité et sauvegardes

- `/health` vérifie que le processus web répond; `/ready` vérifie également l'accès à PostgreSQL.
- Render utilise `/health` comme contrôle de vie. Utilise `/ready` pour les alertes de disponibilité
  qui doivent détecter une base inaccessible.
- Active les sauvegardes automatiques PostgreSQL/Supabase selon la rétention requise par le centre.
  Planifie un test périodique de restauration vers une base isolée; une sauvegarde non restaurée
  n'est pas une procédure de reprise vérifiée.
- Pour les connexions PostgreSQL persistantes, `DJANGO_DB_CONN_MAX_AGE` vaut 60 secondes par défaut
  en production; ajuste-le à la limite de connexions et au mode de pool du fournisseur.

## Structure

```
backend/
├── configs/          # settings, urls, wsgi/asgi, pagination
├── users/            # modèle User (rôles), JWT, permissions, cloisonnement médecin
├── services/         # départements de l'hôpital (nom + couleur du cachet)
├── speciality/       # spécialités des médecins
├── doctor/           # fiches médecins
├── patients/         # dossier patient
├── medical_history/  # antécédents
├── appointments/     # rendez-vous
├── consultations/    # consultations
├── prescriptions/    # ordonnances + lignes
├── pharmacy/         # médicaments, lots, mouvements de stock
├── laboratory/       # examens, demandes, résultats
├── billing/          # articles, factures, lignes, paiements
├── notifications/    # notifications utilisateur
├── audit/            # journal d'audit (lecture seule, ADMIN)
└── stats/            # agrégats du tableau de bord (sans modèle)
```

## Rôles

`ADMIN`, `DOCTOR`, `RECEPTIONIST`, `LABORANT`, `PHARMACIST`, `CASHIER`.
Les permissions sont **refusées par défaut** : chaque endpoint déclare explicitement les rôles
autorisés en lecture et en écriture. Voir le tableau détaillé dans
[`../BACKEND_CHANGES.md`](../BACKEND_CHANGES.md) §4.
