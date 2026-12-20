# SimpliSave

SimpliSave helps a household plan spending between paychecks. Track bills, pay-in-4 purchases, baby expenses, and savings goals in one shared ledger. Amounts use USD and are stored in integer cents.

To try the sample household, download and open [Preview.html](Preview.html) in your browser. The demo saves changes in that browser. Open Banks to try the review queue with sample data. Plaid is available only in the self-hosted app. The self-hosted app below uses SQLite and shares changes between household members over Tailscale.

## First install in a Proxmox Docker container

Choose this option for an existing Linux LXC running Docker with the Compose v2 plugin, Python 3 and tar. From Windows PowerShell in this Git checkout, specify the Proxmox SSH destination, numeric CT ID and expected short hostname. Replace the example values with yours. Use an account that can run `pct exec` as root and verify the SSH fingerprint. Add `-CheckOnly` to check the local archive without connecting.

```powershell
.\Deploy-SimpliSave.ps1 -Target root@proxmox -GuestId 123 -GuestName apps
```

For troubleshooting, add `-Diagnose` to the command above. This checks the archive, SSH, CT status, hostname, Docker, Compose, Python, tar and any existing install. If a saved address exists, it also tests HTTPS from your PC. It sends no archive and makes no server changes. The local, ignored `.deploy-check` file stores the latest stage or result without credentials or raw logs.

The launcher checks the guest name and streams committed files into a new `/opt/simplisave` directory inside that guest. It runs a dedicated Tailscale container alongside the app. Neither container publishes a host port. The app listens only on their shared loopback interface. There is no need to change an existing gateway, install Tailscale on Proxmox or pass a TUN device through to the guest.

1. Enable MagicDNS and HTTPS certificates in your tailnet. Enter your own Tailscale login email at the installer prompt.
2. Follow the printed Tailscale link to register the new device. Approve the device if required and restrict access to its HTTPS port 443 to your household in the tailnet policy. The installer uses [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) and refuses a public Funnel on that port.
3. Keep Tailscale connected on your PC for the final HTTPS check. Open the printed URL and [add your partner](#add-your-partner). Use the actual URL, including the trailing slash, for Plaid.

If the files were extracted but the installer stopped, resolve the reported issue and add `-Resume` to your original command. Use this only for a trusted installation you started. It runs the installer already in the guest, reuses the existing configuration and data, and skips packaging and upload. If a saved route exists, it only checks HTTPS. SSH may ask for your password again when starting the installer or reading the saved address.

```powershell
.\Deploy-SimpliSave.ps1 -Target root@proxmox -GuestId 123 -GuestName apps -Resume
```

You can also resume from the guest console as root with `python3 /opt/simplisave/deploy_guest.py`. To inspect services run `cd /opt/simplisave` then `docker compose -f compose.guest.yaml ps`. If only the client check failed, try the printed URL after checking device approval, HTTPS and the signed-in identity.

For upgrades, back up the database and keep `.env`, `data`, `backups` and the `simplisave_tailnet-state` Docker volume private and intact. Replace the source files in place and rerun `python3 deploy_guest.py`. Use `docker compose -f compose.guest.yaml down` to stop the guest stack without deleting the device identity. Avoid `down -v`.

## First install from Windows on a Linux host already running Tailscale

Use a trusted Linux host with Python 3, iproute2, Docker Engine with Compose v2, sudo and Tailscale already signed in. Use an untagged Tailscale client device for your household login. Enable MagicDNS and HTTPS certificates. Limit access to the new HTTPS port in your tailnet policy. Only trusted users should have shell access to the server.

From PowerShell in this Git checkout, run the launcher and supply your SSH destination (such as `user@server`) when prompted. Check the host fingerprint before accepting a new SSH connection. The server will ask for the first member's Tailscale email and installation confirmation. Use your own Tailscale account, even if the server runs under another account.

```powershell
.\Deploy-SimpliSave.ps1
```

Add `-Target user@server -CheckOnly` to test local packaging without connecting. The launcher sends a Git archive of HEAD into a **new** private `~/simplisave` directory. There is no GitHub login needed on the server. The archive excludes uncommitted files, local secrets and budget data. The installer checks for existing deployments and listeners, builds the app, waits for health, checks anonymous requests are rejected, and uses [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) only on HTTPS port **8444**. It leaves port 443 alone. To choose a different unused HTTPS port add `-HttpsPort 9443`. Local port 8080 must be free.

Open the printed URL from your own Tailscale device and check **Household** before adding your partner. Include the exact port and trailing slash when registering your Plaid redirect URI. For example, use `https://server.example.ts.net:8444/`. Check `sudo tailscale serve status` and `sudo tailscale funnel status` on the server. The new route must be private. To remove just this Serve route, use `sudo tailscale serve --https=8444 off` with your chosen port.

If setup stops after upload, connect by SSH and run `cd ~/simplisave`. If neither `.env` nor `data` exists, correct the reported issue and retry `python3 deploy_tailnet.py --port 8444`. If setup has already created the data directories, keep them. Inspect `sudo docker compose -p simplisave ps` and `sudo docker compose -p simplisave logs budget`. After fixing the issue, run `sudo docker compose -p simplisave up -d --build --wait`. If the private route was never created, check the port is still unused with `sudo tailscale serve status` before running `sudo tailscale serve --bg --https=8444 http://127.0.0.1:8080`. Never reset the server's whole Serve configuration.

For later upgrades, back up SQLite first. Update the source in place using an archive of the new Git revision, preserving `.env`, `data` and `backups`, and rebuild with the same Compose project name. The launcher is for first installs only.

## Manual install on a dedicated Linux server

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

## Add your partner

1. Give your partner access to this server through your tailnet policy. Each person should sign in to Tailscale with their own identity on their own device. The app uses [Tailscale Serve identity headers](https://tailscale.com/docs/features/tailscale-serve) for sign-in. A shared device signed into one Tailscale account identifies both people as that account.
2. Open **Household** on the hosted app. Under **Household members**, enter their display name and exact Tailscale login. Check the login carefully before granting access. Both members can edit the shared ledger, plans and membership. Only the linked account holder sees their private Plaid balances and review queue.
3. Share the household HTTPS link from that section with your partner. They open it with Tailscale connected. The sign-in help page shows the exact login if it has not yet been added. Adding a member here does not send an invitation or change tailnet permissions. Never share your credentials.

**Household** shows recorded income, personal expenses, each contribution to shared expenses and remaining income for the selected month through today. Choose an income-based or equal split per month. With no recorded income the app uses equal shares. With one income, that person covers the full income-based share. Any unmatched pennies go to the largest fractional shares with ties broken by login. This is a budget calculation and does not create additional payments or move funds.

Use **Add entry** to choose **Earned by** for income or **Expense for** for a shared or personal purchase. Existing expenses without explicit assignments default to Shared, including bank imports. Income defaults to the recording member. In **Income & expense assignments**, set the earner of each recurring paycheck and adjust already recorded entries, including bank imports. Changes to the earner of a schedule apply only to future recordings. Each entry keeps its original author. Personal assignments remain visible to both people.

The local preview uses fictional profiles and browser storage. Switch **Sample profile** to try the two perspectives. This selector is absent from the hosted app and grants no real access.

## Connect a bank

Plaid is optional. Use a separate test deployment or empty test database for [Sandbox](https://plaid.com/docs/sandbox/test-credentials/). Sandbox imports are actual entries in whichever household database you use. They remain there if you switch environments.

1. Back up the database before upgrading. Run `docker compose build` with your usual `INITIAL_LOGIN` configured. Generate one encryption key on the server and store a copy separately from the SQLite backups.

   ```sh
   docker compose run --rm --no-deps budget python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
   ```

2. In the server's `.env` file, set `PLAID_ENV=sandbox`, `PLAID_CLIENT_ID` and `PLAID_SECRET` from [Plaid Dashboard](https://dashboard.plaid.com/developers/keys). Set `PLAID_TOKEN_KEY` to the generated value. Keep this key stable across rebuilds and restores. Restrict the file to the service administrator with `chmod 600 .env`. Never commit or paste secrets into the browser.
3. For [OAuth banks](https://plaid.com/docs/link/oauth/), register the exact HTTPS root URL such as `https://budget.example.ts.net/` in Plaid's allowed redirect URIs and set `PLAID_REDIRECT_URI` to the same value, including the slash. Use your actual Serve hostname. Leave it blank only when testing non-OAuth institutions. Open Link in a browser that can return to the same tab with Tailscale connected. The tab retains a temporary Link token for this redirect.
4. Run `docker compose up -d --build`. Open **Banks**, select **Connect with Plaid** and try First Platypus Bank with `user_good` and `pass_good` in Sandbox. Select **Sync now** to check for posted transactions. History can take several minutes. Test adding and skipping rows, then disconnect the test bank.
5. For a real US bank, enable [Plaid Production access](https://plaid.com/docs/account/billing/) for Transactions and complete any required institution registrations. Check plan costs before connecting. Set `PLAID_ENV=production`, use the matching secret, configure the HTTPS redirect above and run `docker compose up -d` again. Sign in through Plaid Link. Use **Reconnect** for an existing connection to avoid importing the same account twice.

### Review and reconcile

Only the connecting member sees the bank feed in the app. The server requests 90 days of history, checks for updates about every six hours and retries initial history every five minutes. No public webhook or Funnel is needed. **Sync now** fetches changes already available from Plaid. **Refresh** reloads the local queue. Both the host and browser need internet access.

The queue shows up to 100 posted USD transactions at a time, newest first. Positive Plaid amounts become expenses and negative amounts become income, including refunds. Adjust categories before adding, or select several rows to add or skip together. A possible duplicate means the same amount and direction within three days of a ledger entry. Check transfers, refunds, credit card payments and bills you already recorded. Skipped rows stay out of the ledger. Corrections and removals to accepted transactions prompt you to check the existing entry in Transactions. Edit or delete it there as needed, then dismiss the alert.

Added entries are visible to all household members and affect budgets, exports and Payday cash immediately. After importing historical transactions, update the combined cash balance on Payday to avoid counting old activity twice. Banks displays private, cached USD balances from [Plaid Accounts](https://plaid.com/docs/api/accounts/) at each successful balance refresh. The time displayed is when the app checked the cache. Balances may be older and remain separate from Payday cash and shared net worth. Disconnecting revokes access and removes the private feed and bank attribution while retaining accepted ledger entries. Disconnect before changing Plaid environments or retiring the server.

Access tokens are encrypted with Fernet. SQLite and its snapshots still contain transaction details, cached balances and masked account labels in plaintext. Protect the host, volumes, backups and Docker access. JSON exports omit connection credentials, sync cursors and the private feed. Use the SQLite snapshot and the original encryption key for a full restore.

## Monthly trends

Open Overview and choose a month. The 6M and 12M buttons set the range ending that month. Select a bar for income, expenses, net cash flow and the change in spending. For the current month, the comparison uses the same number of days in the prior month, up to its last day. Bars include recorded entries through today, excluding future entries and unreviewed bank activity. Filter by category and open the selected month?s transactions to inspect individual purchases. Clear the category chip to see everything.

## Household planning

- **Insights** shows a daily spending calendar and a household breakdown for the selected month. Under Assign expenses, choose Shared or a person. This changes the breakdown and leaves the entry author intact.
- **Budget rollover** in Insights adds unused category money from the chosen start month to the following month. The base limit remains editable. Future carry is recalculated from budgets and expenses, with a floor of zero each month. Turn it off to return to base limits.
- **Recurring charges** estimates weekly, biweekly, monthly or quarterly renewals from the last three charges at similar intervals for each merchant. Check the next estimated date and any price change. Hide false positives. These estimates never create bills or ledger entries.
- **Merchant categories** shows suggestions for bank review. The app uses the most recent recorded entry of the same type with the same merchant name, ignoring case and repeated spaces. Matching and recurring charges use roughly 13 months of household entries.
- **Payday** lets you enter an estimated daily spend and hypothetical purchase. The forecast uses the last 30 days of spending excluding linked payments, counts unpaid commitments through payday and lets planned everyday spending draw down the essentials buffer. A separate scenario includes the scheduled paycheck. Trying amounts never writes an expense.
- **Goals** lets you put money into a savings bucket or release it. Reserves are part of household cash. No funds move between bank accounts.
- **Wealth** tracks shared assets and debts. Add manual balances and optionally include Payday cash once. Save dated snapshots to compare net worth. The debt calculator compares [snowball and highest-interest-first payoff](https://files.consumerfinance.gov/f/documents/cfpb_ymyg-toolkit_reducing-debt-worksheet.pdf) with a constant monthly budget, interest rounded to cents, fixed minimum payments and no new charges. The estimates stop at 600 months. Recording a payment in the ledger does not change manual balances.
- **Alerts** lists upcoming bills, overdue payments, budgets at or above 90%, price increases and bank issues. In the hosted app, supported browsers can opt into a count-only device reminder once a day when the app loads active alerts. There is no scheduled background push while the app is closed.

Version 5 JSON exports include planning settings, manual balances and net worth history. Import restores the planning document only if the household has not saved one. The app rejects stale updates when someone else has saved a newer version. Private Plaid balances are excluded.

## Use the budget

In Household, enter the second member’s Tailscale login and display name. Both members can manage the budget and membership. To rename a member in Settings, save the same login with the new name. In Overview select a month and set each category’s budget. Use Add entry to record income or expenses. Select an existing transaction to edit, inspect its attribution, or delete it. Use matching category names to track spending against a limit.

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


## Development checks

From the repository root, run `python -m unittest -v` with cryptography and Pydantic 2 installed, then `node --test ui/finance.test.mjs ui/household.test.mjs`. The tests use in-memory SQLite and mock Plaid responses. From `ui`, run `npm install` and `npm run build` to type-check and bundle the app. After editing the shared dashboard JS or CSS, run `python ui/update-preview.py` from the root to refresh the single-file preview.
