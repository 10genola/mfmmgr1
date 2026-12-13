# MFM registration setup

Family checkout combines **$225.00 USD per child** into one Zelle payment. Earlier registrations that already selected or reported a **$200.00** Zelle payment retain that amount. Existing PayPal transactions continue to reconcile at their original totals.

## Updating your existing deployment

Deploy the updated Apps Script web app before publishing the HTML to enforce one activity selection per section when registrations are saved.

1. Open your existing Google Apps Script project.
2. Replace the contents of your existing code file and save. The standalone **Code.gs** and **MFMRegistration.gs** in the deployment ZIP contain the same code. For a project configured with Script Properties, use **google-apps-script.js**.
3. For the Script Properties version, confirm `SPREADSHEET_ID` points to the existing workbook and `REGISTRATION_SHEET_ID` is the numeric `gid` of the registration tab. For `gid=0`, enter `0`. If the saved tab ID differs, check where earlier registrations are stored before changing the binding.
4. If you need to set up payment recovery for existing PayPal orders, run **installRecoveryTrigger** and approve permissions if asked. It sets up one five-minute recovery trigger.
5. Choose **Deploy → Manage deployments → Edit (pencil) → New version → Deploy**. Editing the existing deployment preserves its `/exec` URL. If you create a new deployment, update `GOOGLE_SHEET_URL` in **index.html** to its new `/exec` URL before publishing.
6. Publish **index.html** through Cloudflare Pages, then refresh the registration page to use the family form.
7. Complete the sandbox checks below before accepting real payments.

## Registering a family

Use **Add another adult/child** before paying. The form supports up to 10 participants. Complete all required fields for each child and select exactly one option in each activity section. **Not Interested** counts as a selection in either section.

| Section | Options |
| --- | --- |
| Retreat Activities 1 | Climbing Towers, Pedal Carts, Archery, Giant Swing, Rappelling, Giant Ladder, Axe Throwing, Not Interested |
| Retreat Activities 2 | Basketball, Soccer, Volleyball, Chess, Checkers, Not Interested |

**Sheet1** receives one row per participant. The rows share a **Family Payment Code**, and column N (**Outdoor Activities**) stores both activity groups with their section labels. Previously saved registrations retain their original selections. The migration renames **Outdoor Sports** or **Zipline** and labels older zip line answers as **Zip line: Yes** or **Zip line: No**.

The Retreat Release Waiver forms must be complete for each participant. Select **Yes** in the waiver section for each child before saving and continuing to payment. The script stores the answer in both existing waiver columns for compatibility.

The original older POC sheet without registration IDs and token hashes cannot be converted automatically. Keep that sheet for reconciliation and start a blank spreadsheet if you are upgrading from that original version. A sheet whose first 23 headers match this package upgrades automatically.

## First-time setup

Use a sandbox setup for testing. Create a blank Google spreadsheet and open **Extensions → Apps Script**. Paste the backend code. In **Project Settings → Script Properties**, set `SPREADSHEET_ID` to the ID between `/d/` and `/edit` in the spreadsheet URL.

For a deployment that also reconciles earlier PayPal orders, use the existing account credentials. The values below are for testing with PayPal sandbox.

| Property | Value |
| --- | --- |
| `PAYPAL_CLIENT_ID` | Recipient app's sandbox Client ID |
| `PAYPAL_CLIENT_SECRET` | Matching sandbox Client Secret |
| `PAYPAL_MERCHANT_ID` | Recipient's sandbox merchant ID, not an email |
| `PAYPAL_ENV` | `sandbox` |

Keep the Client Secret in Script Properties only. For deployments with earlier PayPal orders, run **installRecoveryTrigger** and authorize it. Deploy as a **Web app**, executing as **Me**, accessible to **Anyone**. Set the resulting `/exec` URL in `index.html`.

The combined waiver link points to the church's [Retreat Release Waiver forms folder](https://drive.google.com/drive/folders/1Rvsj79vTWxB7JWK2VP33d5Z4GvpgidlC). Ensure attendees have access to that folder and that the pastor list is current.

To preview the site locally, run the following from the repository.

```sh
python3 -m http.server 8090
```

Open http://127.0.0.1:8090/ . For public use, upload `index.html` to an HTTPS static host. The backend code belongs in Apps Script. Do not use `no-cors`; the form must read the save and payment-verification responses.

## Payment behavior

- The server validates the required fields and waivers for every participant and saves the rows as **Zelle Pending** with instructions for the combined total.
- Retrying identical details restores the same registration. Ask the organizer to correct a record once its payment method or report is recorded.
- Opening the main registration URL starts a fresh form. After saving, refresh the URL containing the `registration` reference in the original browser tab to restore the submission, including after a lost save response. The access token stays in session storage in that tab.
- Each registration has a short-lived payment operation lock. PayPal calls run outside the shared spreadsheet lock so other families can keep registering. If an execution stops unexpectedly, its operation lock expires after ten minutes.
- Background recovery checks up to ten earlier Pending PayPal orders per run. It can capture an approved order after the browser closes and record **Paid** once there is a completed capture matching the saved amount, recipient, currency, and registration. Apps Script retains the saved request IDs to reconcile interrupted payments safely.
- If an earlier online payment is pending or unresolved, wait for reconciliation before asking the member to send a Zelle payment.

## Zelle payments

After saving or reopening an unpaid family checkout, the page displays three steps when the server records **Zelle Pending**.

1. Use **Copy Zelle memo** in the highlighted first step to copy the **Family Payment Code**.
2. Send the full amount shown through Zelle to **giving@mfmnewyork.org**. Enter the short code in the Zelle memo before sending. A single combined transfer covers every participant on the form.
3. Text a payment screenshot and the short payment code to **347-636-1866**. One screenshot is required for each transfer. One combined transfer needs one screenshot for the entire family.

Confirm the screenshot was sent, then report payment. The church checks the transfer in its bank account before confirming the registrations.

Earlier individual registrations continue to use their displayed registration reference. Refresh any previously opened payment page to load the required screenshot confirmation before reporting payment.

If the payment instructions fail to load temporarily, use the retry button to load them.

| Payment Status | Meaning | Organizer action |
| --- | --- | --- |
| Pending | Registration saved; payment not confirmed | Await payment |
| Zelle Pending | Zelle instructions are ready | Await transfer and report |
| Zelle | Member reports payment and confirms sending the required screenshot | Check the church's bank activity |
| Coordinator | Member previously reported paying a coordinator | Confirm receipt with that coordinator |
| Paid | Online payment verified, or receipt confirmed by organizer | Registration confirmed |

To confirm a family payment, match the texted screenshot and the actual bank receipt to the **Family Payment Code** and total. Filter **Sheet1** by that code and mark each associated row **Paid**. Record the amount for each participant in **Paid Amount** and the receipt date in **Paid At**. For earlier individual payments, match by the existing registration reference.

## Earlier coordinator payments

Earlier coordinator reports remain in **Coordinator** status while the church verifies receipt. After confirming receipt with the coordinator, the organizer can change Payment Status to **Paid**.

## Sandbox acceptance checks

Point a test copy of **index.html** at a sandbox Apps Script deployment backed by a test spreadsheet. Use separate sandbox buyer and recipient accounts for earlier PayPal checkouts. For the Zelle steps, simulate reporting a transfer in the form.

1. Add a second participant. Check that each child needs one selection per activity section and a completed waiver. Verify that choosing another option, including **Not Interested**, replaces the choice in its own section.
2. Submit the form and verify two participant rows with the same **Family Payment Code**, the correct activity selections in column N, and a **$450.00** family total. Refresh or retry the save and verify the same rows and payment code.
3. Verify both rows reach **Zelle Pending** and the page displays the combined Zelle payment instructions. Confirm the page requires the screenshot acknowledgment before reporting payment. Simulate reporting the payment and verify **Zelle** for both rows. Mark the two test rows **Paid** and confirm the page updates after refreshing.
4. Restore earlier sandbox records. Verify a selected or reported Zelle payment retains its **$200.00** amount, a coordinator report retains **Coordinator** status, and an unstarted registration automatically receives the current **$225.00** Zelle instructions. Verify an unresolved earlier online payment keeps the Zelle instructions hidden. For an existing approved PayPal order, verify recovery records the original amount and a matching capture.
5. Move another tab before the registration tab and add a Notes column to the right of the app-managed columns. Verify that the original registration tab still receives updates and that older records and notes are intact.

Run `node run-checks.cjs` for every offline check. This runs JavaScript syntax checks, the regression suite in `payment-tests.cjs`, and the interrupted-write suite in `failure-tests.cjs`. It tests server validation, migration, payment verification, legacy price preservation, Zelle and coordinator races, retry behavior, expired-order handling, recovery, and frontend confirmation callbacks using simulated Google and PayPal services. It does not test Google deployment permissions, browser CORS, account credentials, or PayPal's hosted checkout. No account credentials or money are used by this suite.

For the full-page browser suite, install Playwright and Chromium (`npm install --no-save playwright`, then `npx playwright install chromium`) and run `node run-checks.cjs --browser`. It uses simulated services to check keyboard selection, form validation, session restoration, payment instructions, Zelle reporting, and version mismatches. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to use an existing Chromium installation.

## Troubleshooting and operations

- Check **Last Payment Check** and **Payment Error** in the spreadsheet. API errors return JSON with `ok:false`, so an Apps Script execution marked Completed does not by itself mean a payment succeeded.
- The automatic `REGISTRATION_TAB_<spreadsheet ID>` Script Property pins the registration tab. Keep it intact when it matches the intended tab. The script stops if the configured `REGISTRATION_SHEET_ID` disagrees with this pin or the selected tab is missing. Review the existing registrations and payment records before changing a conflicting pin.
- Add organizer columns, such as Notes, to the right of the app-managed columns. Use the **Family Payment Code** header to locate and filter the family payment column.
- Keep the payment tracking columns intact. **PayPal Context** stores quote details for earlier PayPal orders and the current Zelle fee for new payments. Review unresolved PayPal orders in the recipient's PayPal account before changing payment status.
- If a create-order response was lost and could not be recovered within five hours, the app asks for organizer assistance. It does not assume an old idempotency key still prevents duplicates indefinitely.
- If you switch PayPal environment, merchant, or Client ID, existing checkouts are blocked from being reused under the different configuration. Use a separate spreadsheet for live registrations.
- Recovery depends on Google Apps Script execution limits, quotas, and trigger availability. Check **Triggers** and **Executions** after deployment.
- Closing the browser tab may lose access to its registration token. The organizer can locate the registration by its displayed reference; server recovery continues independently.
- Confirmation emails, refunds/disputes tracking, capacity limits, and spam protection are not implemented. Paid reflects successful verification or organizer confirmation, not subsequent refund/dispute status.

## Going live

After sandbox acceptance, follow the deployment steps above against the live project and spreadsheet. Preserve the PayPal Script Properties and recovery trigger when deploying to a project with earlier PayPal orders.

References: [PayPal funding-failure handling](https://developer.paypal.com/v5/checkout/handle-funding-failure/), [PayPal order updates](https://developer.paypal.com/api/orders/v2/orders-patch), [PayPal request ID retention](https://developer.paypal.com/sdk/orders/v2/orders-create/), [Apps Script installable triggers](https://developers.google.com/apps-script/guides/triggers/installable).
