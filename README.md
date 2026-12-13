# MFM registration

Register up to 10 participants on one form. Use **Add another participant** before paying and complete the required fields for each child. Choose at least one option in each of the two activity sections. Select multiple activities, or choose **Not Interested** by itself within a section.

Send the family total of **$225.00 USD per child** through Zelle to **giving@mfmnewyork.org**. Copy the family payment code into the Zelle memo. Text the required screenshot for each transfer to **347-636-1866**. A single transfer and screenshot cover everyone on the form. Confirm that you sent the screenshot before reporting payment. The church checks its bank account and marks each participant paid in **Sheet1**.

See **SETUP.md** for installation and updates. Deploy a new version of the existing Apps Script web app before publishing the HTML to enable family checkout.

- **index.html** — registration form; upload to the static website host.
- **google-apps-script.js** — backend; paste into Google Apps Script and deploy a new version.
- **SETUP.md** — configuration, deployment, and sandbox testing instructions.
- **run-checks.cjs** — run all offline checks with `node run-checks.cjs`.
- **payment-tests.cjs** — regression checks using simulated Google and PayPal services.
- **failure-tests.cjs** — simulated interrupted writes and retries.
- **browser-tests.cjs** — optional full-page Chromium checks with simulated services; see SETUP.md.

The backend preserves existing registrations from the previous 23-column version and adds its tracking columns automatically.
