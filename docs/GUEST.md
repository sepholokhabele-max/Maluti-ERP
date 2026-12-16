# Guest Wi-Fi, ordering from the table and hotel room requests (S-ERP 1.29.1)

Patrons of a restaurant, bar, lodge or hotel use their own phone:

1. **Get on the Wi-Fi and sign up once** with their name, cell number and a password (no app to install).
2. **Say where they are:**
   - **At a table:** type the table number ("T5", "5" or "table 5"), or scan the QR on the table.
   - **In a room:** scan the QR in the room, or type the room number. A typed room number only works if the guest's cell number is the one on the booking.
3. **Order from the online menu.** The menu is the till's products. Categories can be hidden from guests under *Products → Categories*. Items sold by weight are never shown.
4. **The staff are alerted.**
   - **Tills:** every restaurant till beeps, the 🔔 button pulses, and the table glows on the floor plan.
   - **Front desk:** room requests also show under *Rooms → Front desk*.
   - **Accepting an order** sends it to the kitchen / bar display. A table order is added to the table's bill; room service is charged to the room.
   - **Declining an order** needs a reason, which the guest sees.
5. **Follow the bill live.**
   - **Tables:** each item shows *ordered → being prepared → ready → served*.
   - **Rooms:** nights so far, extras, restaurant / bar charges and any deposit.
6. **Call the waiter, ask for the bill, or ask reception** for cleaning, towels, maintenance, laundry, a late check-out, a wake-up call or the bill.
   - "Clean my room" also puts the room on the housekeeping list.
7. **Pay a table bill from the phone** with My Wallet (a request in the app) or another wallet through the switch (a code).
   - When the wallet approves, the sale is closed, fiscalised (Lekuka) and the receipt opens on the phone.
   - The waiter gets a "paid from the phone" notice.
   - Hotel guests pay at check-out as before.

## Switching it on

*Settings → Guest Wi-Fi & table ordering*:

| Option | What it does |
|---|---|
| Guests may sign in and order | the main switch |
| Auto-accept | orders from guests who scanned the table QR, and room-service orders, go straight to the kitchen; staff only get a notice |
| Must scan the table QR | typing a table number is not enough (stops ordering on someone else's table) |
| Pay from the phone | needs *My Wallet payments* switched on (demo or live) |
| Add guests to Contacts | tagged `guest-wifi`; an existing contact with the same number is reused |
| Hotel / lodge rooms | room QR, room service, housekeeping and other requests |
| Room service charged to the room | the order is paid "on account" by the guest and settled at check-out |
| Till for guest orders | the session used when no waiter is involved (auto-accept, phone payments); empty = any open restaurant till |

**Table and room cards:** *Print the cards* makes an A4 sheet with one card per table and per room. Each card has a QR and the Wi-Fi details. *New code* switches a card off (if one is stolen or copied).

The QR codes use the public address under *Settings → Company → receipt QR* (or `MALUTI_PUBLIC_URL`). Otherwise they use the server's network address, which phones on the guest Wi-Fi must be able to reach.

## Wi-Fi

- **Not through S-ERP:** guests join the Wi-Fi however you run it today.
- **Show the password:** after signing in (and on the table cards) guests see the network name, the password and a join-QR for friends.
- **MikroTik hotspot (captive portal):** S-ERP becomes the sign-in page of the guest Wi-Fi.
  1. The router sends new phones to `/guest` with their MAC and the hotspot's login address.
  2. After the guest signs up, the phone is logged in to the hotspot, by trial login (`T-<MAC>`, no password) or one shared hotspot user.
  3. *MikroTik set-up* gives the RouterOS commands (walled garden for the S-ERP server, trial / HTTP-PAP login) and a `login.html` to upload to the router.
  4. Only routers on the local network (or the address you set) are accepted as login targets.

## Safety

- **Prices** always come from the server. Guests cannot set prices or discounts, but promotions apply.
- **Stale tills:** each open order has a revision. A till holding an old copy cannot overwrite items a guest added (the till reloads the order and says so). Taking payment against an out-of-date total is refused the same way.
- **One payment at a time:** while a phone payment is waiting, the guest cannot add to the bill.
- **Mismatched payments:** if the bill changed or the till session closed after the guest paid, the waiter gets an alert to finish it at the till. The approved payment is also listed on the *My Wallet payments* screen.
- **Privacy:** guests are let go of the table when the bill is paid, and of the room at check-out, so the next party never sees their bill.
- **Accounts:**
  - Wrong passwords lock the number for 15 minutes after 5 tries.
  - The public pages are rate-limited.
  - Waiters can reset a guest's password from the 🔔 panel (*Guest forgot password…*). With SMS set up, guests can reset it themselves by SMS code.

## Files

- **Server:** `server/services/guest.js`, `server/routes/guest.js` (public `/api/guest/*`, `/t/<code>`, `/room/<code>`; tills `/api/pos/guest-requests`; front desk `/api/rooms/guest-requests`; settings `/api/guest-admin/*`)
- **Guest phone page:** `public/guest/` (English / Sesotho)
- **Staff screens:** `public/js/guestui.js` (settings), alerts in `public/js/pos.js` and `public/js/roomsui.js`
- **Migration 34:**
  - new tables `guests`, `guest_sessions`, `guest_requests`;
  - table and room QR codes;
  - `categories.guest_menu`;
  - `orders.rev`
- **Tests:**
  - smoke: the full table and room flows;
  - browser: `server/test/ui/ui37.js`
