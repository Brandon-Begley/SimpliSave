# Common Ledger

Common Ledger helps a household plan spending between paychecks. Track bills, pay-in-4 purchases, baby expenses, and savings goals in one shared ledger. Amounts use USD and are stored in integer cents.

To try the sample household, download and open [Preview.html](Preview.html) in your browser. The demo saves changes in that browser. The self-hosted app below uses SQLite and shares changes between household members over Tailscale.

## Install on Linux

Use a Linux server with Docker Engine, the Compose plugin, and Tailscale signed in. Enable MagicDNS and HTTPS certificates in the tailnet. Use a dedicated Serve hostname or check `tailscale serve status` first since this deployment uses the root HTTPS route. Only trusted users and processes should have local access to the server. A local client can supply its own identity header.

From the project directory on the server, prepare the volume directories for the container user.

```sh
sudo install -d -o 10001 -g 10001 -m 0700 data backups
cp .env.example .env
${EDITOR:-vi} .env
```

Set `INITIAL_LOGIN` to the first member’s exact Tailscale login and `TZ` to your local IANA time zone. The first startup seeds that member into the empty database. Keep this login in the environment for the authenticated healthcheck.

```sh
docker compose up -d
docker compose ps
sudo tailscale serve --bg http://127.0.0.1:8080
tailscale serve status
```

Open the HTTPS URL printed by Serve from a signed-in user device. The hostname comes from the server’s MagicDNS name. A node named `budget` gets `https://budget.<tailnet>.ts.net`. Restrict access to HTTPS on this node to the household in your tailnet policy. Use Serve only and check `tailscale funnel status` to confirm public forwarding is disabled. [Tailscale Serve documentation](https://tailscale.com/docs/features/tailscale-serve)

Linux host networking lets the single container bind directly to `127.0.0.1:8080`. All routes, including static files and `/healthz`, require a mapped identity. The healthcheck uses the configured first login over loopback. Serve supplies identity headers for user devices. Requests from tagged clients have no user login.

## Use the budget

In Settings, enter the second member’s Tailscale login and display name. Both members can manage the budget and membership. To rename a member, save the same login with the new name. In Overview select a month and set each category’s budget. Use Add entry to record income or expenses. Select an existing transaction to edit, inspect its attribution, or delete it. Use matching category names to track spending against a limit.

Install from the browser’s app menu, or use Add to Home Screen on iOS. The app needs an active tailnet connection for financial data. Its service worker provides an offline reconnect page and keeps financial responses out of offline storage.

Settings exports all months of transactions and category budgets. JSON import validates the whole file and merges missing records in one transaction. Existing entry IDs and month/category pairs are skipped. Imported records are attributed to the importing member. Membership and activity history are part of the full SQLite backup.

## Payday timeline and calendar

Add a separate paycheck schedule for each earner and pay frequency. The timeline uses the next household payday from either schedule. Schedule paydays and bills once, weekly, every two weeks, or monthly. Monthly dates falling after the end of a shorter month move to its last day. The timeline shows scheduled activity from today through the next unrecorded payday within a year. Its due total includes unpaid items before that payday, excluding items on payday itself. Without a payday in that window it shows the next 14 days. The calendar includes recorded and upcoming occurrences for the month you select. Choose a date to see or record a payment. Recording a bill, paycheck, or installment creates a single linked ledger entry. Deleting that entry reopens the occurrence. Removing a schedule keeps previously recorded transactions.

Open Overview for balances and installment plans, Transactions for the ledger, and Settings to choose Bright, Dark, or Soft appearance. Appearance is saved per browser. Version 3 JSON exports include the schedules and links to recorded transactions.

## Cash, savings, and baby expenses

On Payday, enter the combined current cash balance of the accounts you budget from, including reserves held for goals. Reconcile it whenever needed. Recorded income and expenses through today update the balance. The safe-to-spend estimate subtracts unpaid scheduled bills and installments through payday (including overdue items and payday itself), future-dated ledger expenses through that date, savings reserves, and your essentials buffer. Expected paychecks do not increase the estimate until recorded. Without an upcoming payday in the next year, the estimate covers 14 days. Keep the essentials buffer for spending you have not already scheduled or reserved.

In Goals, set a target and record how much cash you have already set aside. Changing a reserve changes available spending without creating an expense. Remove the goal or reduce the reserve to release the cash.

In Baby, select a month to log purchases, set category budgets, schedule recurring childcare or supplies, enter a pay-in-4 purchase, or reserve money for a baby goal. Baby expenses use shared ledger categories beginning with `Baby / `. Calendar and Payday record scheduled payments into the same category. General ledger entries and plans using this prefix also appear in Baby. Version 4 JSON exports include goals and the cash adjustment. Imports keep existing goals and cash settings, and restore the cash adjustment only into an empty ledger.

## Installment purchases

Use Add plan on the overview to enter the provider, purchase, total, first due date, and payment schedule. The default is four payments spaced 14 days apart. The schedule splits any extra cents across the first payments. Record each actual payment with its payment date. This creates one expense in the selected category and reduces the remaining balance. To reverse a payment, delete its linked transaction. JSON exports include installment plans and payment links. Older budget exports can still be imported.

## Operations

Yoyo applies pending SQL migrations at startup under a migration lock. Before updating, take a backup and then run `docker compose up -d --build`. View startup and backup errors with `docker compose logs budget`.

The running service checks every minute after 02:00 in the configured time zone. It writes one SQLite CLI `.backup` snapshot per day, validates it with `PRAGMA integrity_check`, then atomically renames it into `./backups`. Starting the service later that day catches up. Completed snapshots are retained for 30 calendar days. The container needs free disk space for both volumes.

To take an additional snapshot before an update, run the following from the project directory.

```sh
docker compose exec budget sqlite3 data/budget.sqlite3 ".backup backups/pre-update.sqlite3"
```

To restore a complete snapshot, stop the service, preserve the old data directory, and install the chosen backup as the live database. Replace the example date with the desired snapshot.

```sh
docker compose stop budget
sudo mv data "data-before-restore-$(date +%s)"
sudo install -d -o 10001 -g 10001 -m 0700 data
sudo install -o 10001 -g 10001 -m 0600 backups/budget-YYYY-MM-DD.sqlite3 data/budget.sqlite3
docker compose up -d
```

## Verify the deployment

```sh
docker compose ps
ss -lnt 'sport = :8080'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/
tailscale serve status
```

Expect a healthy container, a single IPv4 loopback listener, and HTTP 401 from the direct request. On a household device, open the Serve URL, add a transaction, and verify the other member can view and edit it. An unmapped tailnet login should receive HTTP 403.
