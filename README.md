# MFM registration

Choose one outdoor activity or **Not Interested** when registering. Pay **$225.00 USD** through **Zelle** to **giving@mfmnewyork.org**, then text a screenshot of your payment to **347-636-1866**. The church confirms payment after matching the transfer in its bank account.

See **SETUP.md** for installation and updates. Deploy a new version of the existing Apps Script web app before publishing the updated HTML.

- **index.html** — registration form; upload to the static website host.
- **google-apps-script.js** — backend; paste into Google Apps Script and deploy a new version.
- **SETUP.md** — configuration, deployment, and sandbox testing instructions.
- **run-checks.cjs** — run all offline checks with `node run-checks.cjs`.
- **payment-tests.cjs** — regression checks using simulated Google and PayPal services.
- **failure-tests.cjs** — simulated interrupted writes and retries.
- **browser-tests.cjs** — optional full-page Chromium checks with simulated services; see SETUP.md.

The backend preserves existing registrations from the previous 23-column version and adds its tracking columns automatically.
