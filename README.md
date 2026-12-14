<p align="center">
  <img src="docs/horizon-logo.png" alt="Horizon" width="480">
</p>

# Horizon

Horizon is a smart Gantt chart for roadmap planning. Staff named resource pools (a developer pool and a testing pool to start, add as many as you need), lay the year's work on the chart, and see whether the plan fits the people you have and the days they actually work.

An estimated activity keeps running until the hours you assign cover its estimate. A fixed-date activity stays on the start and end you set. Weekends are off unless you mark a holiday or a working weekend, and those days change the capacity every assignment draws from. The chart footer shows how hard each pool is loaded each month. Statistics show utilization across the year and the activities that still need people. Distribution histograms show how each pool and each person's time is split by month and activity. Any activity can open a burndown of remaining hours against an even burn.

Plans belong to an account. Sign in and every plan you make is kept on the server and opens on any device; keep as many as you like and switch between them from the header. Share a plan with other accounts and they can edit it with you. A plan saves by itself shortly after each change. Export and import as JSON still work.

## Sign in and plans

The landing page is open to everyone; the planner is for signed-in users. Sign in with your organization's OpenID Connect account, with Yandex or with Google: the buttons a server shows are the ones it has credentials for.

![Landing page with sign-in](docs/screenshots/landing.png)

Once signed in, the same page lists your plans.

![The plans of a signed-in user](docs/screenshots/plans.png)

- **My plans** lists plans you own and plans shared with you, the one changed last on top. A plan someone shared with you is marked "Shared with you."
- Open one, rename it, or duplicate it. A duplicate is a new plan of your own; the people on the original are not copied onto it.
- **Share**, on a plan you own (from the plan list or the planner header), invites an existing account by email. That person can open and edit the plan. Only the owner can delete it or change who has it. Someone a plan was shared with can leave it, and then it disappears from their list.
- An invite works only when that email already belongs to exactly one account. Horizon does not send a message; the plan shows up in that person's list the next time they open it.
- **New plan** starts from the default pools and calendar. **Import JSON** makes a plan from an exported file.
- In the planner, the header shows the plan's name (click to rename), Share when you own it, a switcher to your other plans, and whether the latest changes are saved.
- A plan is saved shortly after each change, and at once when the tab is hidden or you leave the page.
- If a plan was changed somewhere else — another tab, another device, or another person — your edits are kept on the page and a banner asks whether to keep them or reload.
- A browser that still holds a plan from the time Horizon kept plans locally offers to save it to your account after the first sign-in.

## Agents

An agent connects to the same server, at `/mcp`, as one account. It can read that account's plans and level them by changing assignments. It cannot add or edit activities, projects, pools or people. You tell the agent which plan to open, by its name or its id. The account is whichever credential you give it: to work as someone else, use that account's token or sign in as that account.

`MCP_AUTH` chooses what the server accepts. `both` (the default) accepts a personal access token and OAuth. `token` or `oauth` allows only that one.

### Personal access token

Sign in, then open **Access tokens** at `/account/tokens` and create a token. The secret is shown once. The same page lists and revokes the tokens of that account. The steps for Cursor are on `/agents`. From the command line:

```sh
curl -s -c cookies -b cookies -X POST http://localhost:8080/api/tokens \
  -H 'content-type: application/json' -d '{"name":"Agent"}'
```

In development, sign in as another account first with `/auth/login/as/<email or id>`, then create the token. Point the agent at the server with that secret:

```json
{
  "mcpServers": {
    "horizon": {
      "url": "http://localhost:8080/mcp",
      "headers": { "Authorization": "Bearer hzn_…" }
    }
  }
}
```

The header may be `Bearer` plus the secret, or the secret on its own. For OAuth, use the URL with no header: Cursor keeps sending a configured header after sign-in, so the OAuth token never reaches `/mcp` and the client reports "401 after successful authentication".

`GET /api/tokens` lists the tokens of the signed-in account without their secrets. `DELETE /api/tokens/<id>` revokes one. A token cannot create another token.

### OAuth

Leave the header out and the agent signs in through Horizon. It registers itself, sends you to a consent page, and you sign in with the usual providers (or, in development, as a chosen account) before allowing it. The token it receives belongs to that account.

```json
{
  "mcpServers": {
    "horizon": { "url": "http://localhost:8080/mcp" }
  }
}
```

OAuth needs `BASE_URL` to be an `https://` origin, or `http://localhost`. The consent page, the token endpoint and `/mcp` are on that same origin, so a deployment in front of the existing proxy needs no new port.

## Resource pools

Every pool is a named list of people; by default a Developer Pool with 8 developers and a Testing Pool with 4 testers. Each person has their own efficient hours per day (6 by default). Vacations and absences, entered per person as date ranges, remove those working days from that person's capacity and from the hours their assignments book. A month they are allocated for still shows that share: someone at 100% for the month and away for a week of it stays 100% committed.

Assign people to activities by dragging them onto a month in the chart, or level one person day by day from their allocation histogram. The activity sidebar shows who is assigned and does not edit those assignments. Each assignment is a date range with a quota in % of FTE: the share of the person's efficient daily hours spent on the activity (100% = full time, 50% = half a day). One person can work on several activities in parallel, each with its own quota, and can have several ranges on one activity to change the quota over time. Ranges start and end on any working day. For an estimated activity you enter an estimate per pool, and the completion day follows from the assignments ("until done" ranges stop when the estimate is covered). For a fixed-date activity you set the start and end, and the end always falls on a working day. Load is checked day by day: when anyone's quotas on a working day add up to more than 1 FTE (their own efficient hours per day), a warning above the chart lists who, when, by how much, and which activities overlap.

![Development and testing resource pools](docs/screenshots/resource-pool.png)

## Smart Gantt

Swimlanes group activities. Estimated activities run until their hours are covered; fixed-date activities keep the span you set. The footer shows how many people each month uses, and the red line is today.

![Gantt chart with three projects and monthly load](docs/screenshots/gantt.png)

## Statistics

Year totals, monthly utilization, and activities that still need people.

![Utilization charts and activities missing resources](docs/screenshots/statistics.png)

## Allocation distribution

Each pool and each person in it gets a monthly histogram of booked time as a share of a full workload, stacked by activity in shades of its project's colour. Anything above the red line is over-allocated. Click an activity to hide it in every chart of its pool.

![Distribution histograms for two pools and their people](docs/screenshots/distribution.png)

## Working calendar

Weekends are off by default. Click a day to mark a holiday or a working weekend; that month’s working-day count feeds the plan.

![Working calendar for 2026 with holidays and a working weekend](docs/screenshots/calendar.png)

## Burndown

Each activity can show remaining hours against an even burn, including work still left when the assigned people run out.

![Burndown chart for an estimated activity](docs/screenshots/burndown.png)

## Run

Horizon runs in **development mode** by default: nothing has to be configured, and you can sign in without a provider. **Production** refuses to start until its settings are safe; see [deployment.md](deployment.md).

### Development mode

Horizon is in development mode whenever `APP_ENV` is unset or `development`. A sign-in provider is optional there, and `SESSION_SECRET_KEY` may stay empty: sessions are then signed with a built-in development key. There are two ways to run the project in this mode; both need Docker with the Compose plugin for PostgreSQL.

#### In Docker

The `app` container holds the API and the built app:

```sh
cp .env.example .env     # optional: fill in a sign-in provider to offer it
docker compose up --build
```

The app is served at http://localhost:8080.

| URL | |
| --- | --- |
| App | http://localhost:8080 |
| API docs | http://localhost:8080/api/docs |
| Health | http://localhost:8080/health |

The container holds a build of the app, so run the same command again to see a change in the code.

For a throwaway copy of the stack, run it under its own project name (`docker compose -p horizon-scratch up --build`) with other `WEB_PORT` and `DB_PORT` values, so that it shares no database and no port with the stack you work in.

#### By hand, reloading on change

Run the database in Docker and the two processes yourself. The API and the app each reload when a file changes.

```sh
docker compose up -d db                                   # PostgreSQL on localhost:5432
cd backend
python -m venv .venv
.venv\Scripts\activate                                    # or: source .venv/bin/activate
pip install -r requirements-dev.txt
alembic upgrade head
uvicorn app.main:app --reload --port 8000
```

In a second terminal:

```sh
cd frontend
npm install
npm run dev
```

The Vite dev server (http://localhost:5173) forwards `/api` and `/auth` to the API on port 8000, so everything stays same-origin and the session cookie works as in production. To sign in through a real provider from there, set `BASE_URL=http://localhost:5173` in `.env` and register `http://localhost:5173/auth/signin-…` with the provider as well.

#### Sign in without a provider

Development mode needs no sign-in provider. The landing page offers two extra buttons, and each of these addresses signs you in and opens your plans:

| Address | Signs you in as |
| --- | --- |
| `/auth/login/dev` | The dev user, the same one every time |
| `/auth/login/random` | A new user on every visit, with no plans yet |
| `/auth/login/as/<email or id>` | Any existing user, for example one you signed in as through a provider |

Either way of running serves them: open http://localhost:8080/auth/login/dev in Docker, or http://localhost:5173/auth/login/dev by hand.

#### Settings

Settings come from environment variables and from the repository-root `.env`; see [.env.example](.env.example) for all of them. Development mode needs none, but two of them are about the mode itself:

- `APP_ENV` selects the mode. Any value other than `development` and `production`, such as `test`, turns the sign-ins above off and adds no production checks.
- `ENABLE_DEV_LOGIN=true` turns the sign-ins on in such an environment.

Production is not affected by either: `docker-compose.production.yml` forces `APP_ENV=production`, which turns the sign-ins off, and the application refuses to start with `ENABLE_DEV_LOGIN=true`.

## Project layout

```
Horizon/
├── frontend/                Vue 3 app; has everything it needs inside this folder
│   ├── src/views/           HomeView (landing page, plans), PlannerView (the planner)
│   ├── src/components/      Board sections, header, dialogs
│   ├── src/stores/          planner (the open plan and its saving), plans, auth
│   ├── src/services/api.js  Calls to the API
│   ├── src/router/          / and /plan/:id (sign-in required)
│   ├── src/lib/             Planning calculations, the plan document format
│   └── src/assets/          Images the app shows, such as the ones on the landing page
├── backend/                 FastAPI
│   ├── app/api/routes/      auth.py, plans.py, tokens.py
│   ├── app/core/            Settings, database, session, OAuth clients
│   ├── app/mcp/             MCP server: roadmap tools and agent OAuth
│   ├── app/planning/        Assignment edits and nominal load
│   ├── app/models/          User, Plan, PlanEditor, agent credentials
│   ├── app/main.py          The app; serves the built SPA in production
│   ├── alembic/             Migrations
│   └── tests/               pytest
├── docs/                    Screenshots used by this README
├── deploy/                  nginx-proxy snippets for production
├── Dockerfile               Builds the frontend, then the image that runs the API and serves it
├── docker-compose*.yml      Local and production stacks
└── .env.example             Every setting, for both parts
```

The root holds only what the two parts share: the Docker and Compose files, the settings file, this documentation and the license.

## Testing

The backend tests need a PostgreSQL database they may erase:

```sh
cd backend
pip install -r requirements-dev.txt
export TEST_DATABASE_URL=postgresql+asyncpg://horizon:horizon@localhost:5432/horizon_test   # the default
pytest
```

With the Compose database, create that database once: `docker compose exec db createdb -U horizon horizon_test`.

```sh
cd frontend
npm run test:unit        # stores, router and pages
```

## Deployment

Production is one container next to PostgreSQL, behind the shared nginx-proxy. See [deployment.md](deployment.md).

## License

[MIT](LICENSE)
