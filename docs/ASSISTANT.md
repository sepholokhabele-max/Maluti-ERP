# Thuso – the S-ERP assistant (1.32)

Thuso ("help" in Sesotho) is built into S-ERP. Press **✦ Thuso** at the bottom right of any screen, open the **Thuso** tile, or message it on **WhatsApp**.

## What it does

| | Examples |
|---|---|
| **Shows how to use S-ERP** | "How do I receive stock?", "where do I add a cashier?", "what is this screen for?" – step-by-step answers with buttons that open the right screen. It knows the screens this person may open, the setup guide and the explanation notes under every field. |
| **Sets S-ERP up for the business** | "We run a tavern and a small butchery" → the kinds of business and their modules to switch on; the next setup-guide steps; it can fill in company details, add products (with categories and opening stock) and customers / suppliers. |
| **Does everyday jobs** | Draft purchase orders for what is running low (per supplier, from the last 4 weeks' sales), payment reminders to customers who are overdue, the business brief by email / SMS / WhatsApp – now or on a schedule ("every morning at 7"). |
| **Insights from the figures** | Sales against last week, the category that fell, busiest hours, dependence on a few products, gross margin and its trend, products selling below cost, stock running out (days left), dead stock, batches expiring, unpriced till items, overdue debtors, supplier bills due, cash-up differences per cashier, unusual refund patterns, regular customers who stopped buying, setup still open. A daily log keeps two weeks of history. |

## Safety

* **Nothing changes from the chat by itself.** Thuso prepares an action and shows a preview card; it runs only when the person presses **Confirm** (on WhatsApp: replies **YES 45**). Each action can be confirmed once.
* **Same permissions as on screen.** Thuso only offers what the person's role allows, and changes go through S-ERP's own API with that person's session – approval limits (DoA), module switches and the activity log apply as usual. Re-order makes **drafts** only; they are confirmed in Purchasing.
* **Scheduled jobs** run as the person who set them up and stop if that person loses the permission or is deactivated.
* **Business figures and the AI service:** *Assistant → Settings → "Let the AI model read business figures"*. Off: figures never leave the S-ERP server; Thuso still guides and explains, and Insights still work (they are worked out by S-ERP itself).

## The AI model (optional)

Without one, Thuso answers from S-ERP's built-in knowledge (how-to recipes, screens, setup guide, field notes), shows insights and runs jobs – it works with no internet. With one it holds real conversations, reads reports for you and explains what the figures mean, in English, Sesotho or both (follows the language chosen at the top of the screen).

*Assistant → Settings*:
* **Claude (Anthropic)** – recommended. Create an API key at console.anthropic.com → API keys and paste it. Models: Sonnet 5.5 (recommended), Haiku 5.5 (fastest, lowest cost), Opus 5.5 (most capable).
* **OpenAI-compatible server** – e.g. Ollama or LM Studio on a PC in the office (`http://192.168.1.20:11434/v1`), or another provider.
* If the AI service cannot be reached, Thuso answers from the built-in knowledge and says so.
* *Use in the last 30 days* shows answers and tokens per day; the provider's dashboard shows the cost.

## WhatsApp

Uses the official **WhatsApp Business Cloud API** (Meta). S-ERP must be reachable from the internet – set up *Settings → Online access* (Cloudflare Tunnel) first.

**Administrator, once** (*Assistant → WhatsApp*):
1. In Meta for Developers create a Business app, add WhatsApp, and add the business phone number. Note the **Phone number ID**.
2. Create a **permanent access token** (Business settings → System users → generate token with `whatsapp_business_messaging`), and copy the app's **App secret** (App settings → Basic).
3. Paste them in S-ERP, choose which roles may use WhatsApp (default admin and manager) and switch it on.
4. In Meta → WhatsApp → Configuration set the **Callback URL** and **Verify token** shown in S-ERP, and subscribe to **messages**.
5. Optional: an approved message template (one `{{1}}` body variable) lets S-ERP send the brief and job results more than 24 hours after the person's last message (a WhatsApp rule).

**Each person** (*Assistant → WhatsApp*): type the number of their phone → S-ERP shows a code → send `LINK 123456` from that phone to the business number → linked. Only the phone that was typed can use the code, within 15 minutes.

**On WhatsApp:** ask in plain words ("sales today?", "who owes us?", "draft orders for low stock", "how do I add a product?"), or `brief`, `help`, `new` (fresh conversation), `stop` (unlink). Changes come as a numbered preview – reply `YES 45` or `NO 45`. Results of scheduled jobs can be sent to WhatsApp (tick it per job).

Security: every webhook call must carry Meta's signature (app secret); unknown numbers get one reply a day; the remote-work rules of *Access & security* apply; a confirmed change uses a short session marked *whatsapp* in the activity log; every message in and out is logged (*Message log*).

## Where things are

* Server: `server/services/assistant/` – `agent.js` (conversation, tools, offline answers), `knowledge.js`, `insights.js`, `actions.js` (preview / confirm, schedules), `reports.js`, `llm.js` (Claude / OpenAI-compatible), `whatsapp.js`; routes `server/routes/assistant.js` (`/api/assistant/*`, public `/api/whatsapp/webhook`).
* Screens: `public/js/assistant.js` (panel and page), `public/js/onlineui.js` (Online access).
* Migration 37 (`ai_conversations`, `ai_messages`, `ai_actions`, `ai_automations`, `ai_insight_log`, `ai_user_state`, `ai_wa_links`, `ai_wa_log`); migration 38 (`orders.client_ref`, `orders.offline_at`).
* Tests: `server/test/assistant.js` (fake Claude and Meta servers, stand-in cloudflared), browser test `ui40`.
