# Materials calculator (S-ERP 1.30, jobs and product menus 1.31)

*Sales → Materials calculator* (also on the Quotations screen) turns what a customer asks for into the materials, labour and extras needed, priced, and makes a quotation in one step.

Examples:
- a 12 × 2.4 m wall, double skin, with 2 m² of windows → 2 927 bricks, 8 bags of cement, 2 m³ of sand, 10 rolls of brickforce and the bricklaying;
- 80 m² painted twice → one 20 L and one 5 L tin, undercoat, rollers and labour;
- 100 guests → maize meal, rice, meat, vegetables, drinks, plates, cooks and servers;
- 30 school shirts → 50.5 m of fabric, 252 buttons, thread and making.

## Using it

1. **Choose a calculator** on the left.
2. **Fill in what the customer wants.** The materials, labour and extras are worked out as you type.
   - Each line shows what is **needed** (with the waste allowance) and the **quantity to sell** (whole bags, 20 L tins, 6 m lengths, 0.5 m³…).
   - It also shows the **price** with VAT, and warns when there is **not enough stock**.
3. **Adjust this quotation only.**
   - Change a quantity (the customer already has 100 bricks).
   - Type a price (the labour rate for this job).
   - Untick a line (the customer brings their own sand).
   - Set a **markup** on the materials.
   *Reset changes* undoes them.
4. **Choose the customer** (or type a new name and phone) and press *Make the quotation*.
   - A quotation opens in Sales with the same total. Prices on it are without VAT, as always in Sales.
   - The quotation note says what was calculated.
   - *Materials list* prints the list without making a quotation.
5. **Change it later:** on that quotation, *🧮 Recalculate* opens the calculator again with the same figures and customer. Change them and make a new quotation.

## Choosing products from your own list (1.31)

A calculator line does not have to be fixed to one product. Its **Choose from** setting builds a menu from your product list: words that must be in the product name (`brick`, `paint 20`), or `category: Paint`.

- **On the line:** the salesperson picks from a dropdown of every matching product, with its price and stock. "Face brick red – M 4.50 (40 in stock)" instead of the stock brick, say. The quantity stays the same and the price follows the product.
- **Matching:** whole words, so `brick` finds *Face bricks* but not *Brickforce*, and `sand` does not find *Sandpaper*. A number only has to start a word: `20` finds *PVA paint 20L*.
- **Ready-made lines:** they get their menu from the words they were linked by. The editor shows how many products each line's menu offers (hover to see them).

## One quotation for a whole job (1.31)

Use a job when a customer wants a wall **and** its plaster **and** the paint, plus a few items no calculator covers.

1. **Add calculations:** in a calculator, press **＋ Add to a job** and name the part ("Boundary wall"). Choose the next calculator and add it too. The **🧾 Job** box on the left shows what is in the job.
2. **Add other items:** **🛒 Product menu** is built from your product list by category, with search by name, code or barcode. Type quantities next to the items (door frames, padlocks, delivery) and add them.
3. **Check the job:** **Open the job** shows each part with its total (*✏️ Change* reopens it in its calculator, *Update in the job* saves it back), the other items with their quantities and prices, and what the quotation will show.
   - The same product from different parts goes on **one line** (option, on by default).
   - When nobody typed a quantity, the exact needs are added first and rounded once: cement for the wall (3.5 bags) and plaster (6.3 bags) is 10 bags, not 4 + 7.
4. **Make the quotation:** **Make one quotation for the whole job.** Its note lists every part and its figures. *🧮 Recalculate* on the quotation brings the whole job back.

The job is kept in that browser tab until it is quoted or emptied.

## Ready-made calculators

The first time, choose your kind of business (*＋ Ready-made*). S-ERP links each material to **your own products by name**: "cement" finds *Cement 50kg PPC*. Lines without a product, and labour lines, show **"to price"** until you link a product or set a rate. S-ERP never invents prices.

| Industry | Calculators |
|---|---|
| Building & hardware | brick or block wall · concrete slab / foundation · plastering · painting · roof sheeting (IBR / corrugated) · tiling · diamond-mesh fence |
| Workshops & manufacturing | burglar bars / security gates · kitchen cupboards / built-ins · bread batch · **any product with a bill of materials** (🏭 *From a bill of materials*: the quantity to make → every component, scaled, with scrap; priced at cost + markup) |
| Catering & events | event catering per guest · tents, chairs and tables · drinks for a party |
| Printing, signage & tailoring | PVC banner / vinyl · signboard (ACP / Chromadek) · flyers, cards and posters · garments and uniforms |

The quantities are common rules of thumb. Each calculator says what it assumes under *What this calculator assumes*. Check them against your own experience and change them.

## Changing a calculator (managers)

*✏️ Change calculator*, or *＋ New calculator* to build your own.

- **Requirements** are what the customer tells you. Each has a short name that formulas use.
  - **Number:** e.g. `length` in m, with a default, minimum and maximum.
  - **Choice:** each choice can carry extra numbers, for example:
    `Stock brick = 1 ; per_m2=52, cem_m2=0.13`
    `Concrete block = 3 ; per_m2=12.5, cem_m2=0.1`
  - **Worked out:** a formula over the requirements above it, e.g. `max(length * height - openings, 0)`.
- **Lines** are materials, labour, or hire and fees. For each line:
  - **Quantity formula** in the line's own unit, e.g. `area * per_m2 * skins`.
  - **Waste %** is added on top.
  - **Pack size:** the quantity is divided by it (20 for 20 L tins, 6 for 6 m lengths, 50 for packs of plates).
  - **Round to:** 1 = whole packs, 0.5 = half m³, 0 = not rounded.
  - **Price:** the linked **product's** selling price; or a **rate** (labour, hire, fees, or unlinked materials); or a **price formula** (e.g. delivery `km * 2 * 12`).
- **Formulas** can use `+ - * / % ^`, brackets, comparisons (`< <= > >= == !=`), `&&`, `||`, and `ceil floor round(x, decimals) min max abs sqrt if(test, yes, no) pi`.
  - A wrong formula or a name that is not a requirement is refused with a plain message.
  - Lines whose formula gives 0 are left out. Use this to make lines depend on a choice: `area * per_m2 * is_block`.
- **Materials priced at:** *selling price* (+ markup %, default 0) or *cost + markup* (for job shops and manufacturers).
- **Copy** a calculator to make a variant. **Deleting** a calculator does not touch quotations made with it.

## Money details

- **Calculator quotations keep prices with VAT,** like the till (*Prices include VAT* on the quotation, 1.31). Every line is exactly quantity × price: 2 × M 650 = M 1 300.00. Net and VAT are worked back from the total.
- **Invoices from such a quotation** get prices without VAT and the same amounts.
- **Ordinary quotations** can use the same option. Ticking or unticking it converts the prices so each line keeps its amount.

## Files

- **Server:**
  - `server/services/formula.js`: the safe formula language (no eval).
  - `server/services/calculator.js`.
  - `server/services/calc_builtin.js`: the ready-made calculators.
  - `server/routes/calculator.js`: `/api/calc/*`.
- **Screens:** `public/js/calcui.js` (`#/calculator`, `#/calculator/edit/<id>`, `#/calculator/install`)
- **Migration 35:**
  - `calc_templates`, `calc_lines`;
  - `sale_orders.calc_template_id` and `calc_inputs`;
  - `sale_order_lines.unit_price` to 6 decimals.
- **Migration 36:** `calc_lines.choose_from` (filled in from the ready-made match words); `sale_orders.prices_incl`.
- **Job and menu endpoints:** `/api/calc/job/compute`, `/api/calc/job/quote`, `/api/calc/menu`, `/api/calc/product-menu?from=…`.
- **Tests:**
  - smoke: wall, overrides, markup, cost-plus, rates and price formulas, quotation, BOM, formula checks;
  - browser: `server/test/ui/ui38.js`;
  - jobs, product menus and prices with VAT: smoke and `server/test/ui/ui39.js`.
