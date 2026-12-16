// Ready-made calculators for the materials calculator (installed per industry, then fully editable by the business).
// Quantities are common rules of thumb (South African / Lesotho practice) – each template says what it assumes in its notes.
// Prices are never invented: material lines link to the business's own products by name (match: words that must all be in
// the product name); labour and fees start without a rate, which the business sets once.
//
// inputs: { key, label, type: number | select | calc, unit, default, min, max, step, options: [{ label, value, vars }], formula }
// lines:  { kind: material | labour | other, label, formula, unit, waste_pct, pack_size, round_to, unit_price, price_formula, match }

const INDUSTRIES = [
  { key: 'building', name: 'Building & hardware', icon: '🧱', desc: 'Walls, slabs, plaster, paint, roofing, tiling, fencing' },
  { key: 'workshop', name: 'Workshops & manufacturing', icon: '🛠️', desc: 'Burglar bars, cupboards, bakery batches – and any product with a bill of materials' },
  { key: 'catering', name: 'Catering & events', icon: '🍲', desc: 'Food and drink per guest, tents, chairs and tables' },
  { key: 'printing', name: 'Printing, signage & tailoring', icon: '🖨️', desc: 'Banners, signboards, flyers and cards, garments and uniforms' }
];

const yesNo = (key, label, dflt = 1) => ({ key, label, type: 'select', default: dflt, options: [{ label: 'Yes', value: 1 }, { label: 'No', value: 0 }] });

const TEMPLATES = [
  // ================================================================ building & hardware
  {
    key: 'b_wall', industry: 'building', name: 'Brick or block wall',
    description: 'Wall length and height (minus doors and windows) → bricks or blocks, cement, sand, brickforce and bricklaying.',
    notes: 'Stock brick 222×106×73: 52 per m² per skin. Maxi brick 290×140×90: 33 per m². Block 390×190×140: 12.5 per m². 10 mm joints. Mortar class II (1 cement : 6 sand): about 2.5 bags cement and 0.6 m³ sand per 1 000 stock bricks. Brickforce every 4th course. Check against your builder\'s figures and edit if yours differ.',
    inputs: [
      { key: 'length', label: 'Wall length', type: 'number', unit: 'm', default: 10, min: 0, step: 0.1 },
      { key: 'height', label: 'Wall height', type: 'number', unit: 'm', default: 2.4, min: 0, step: 0.1 },
      { key: 'openings', label: 'Doors and windows (area to leave out)', type: 'number', unit: 'm²', default: 0, min: 0, step: 0.1 },
      { key: 'unit', label: 'Brick or block', type: 'select', default: 1, options: [
        { label: 'Stock / NFX brick (222×106×73)', value: 1, vars: { per_m2: 52, cem_m2: 0.13, sand_m2: 0.031, course: 0.085, is_brick: 1, is_maxi: 0, is_block: 0 } },
        { label: 'Maxi brick (290×140×90)', value: 2, vars: { per_m2: 33.3, cem_m2: 0.12, sand_m2: 0.028, course: 0.1, is_brick: 0, is_maxi: 1, is_block: 0 } },
        { label: 'Concrete block (390×190×140)', value: 3, vars: { per_m2: 12.5, cem_m2: 0.1, sand_m2: 0.015, course: 0.2, is_brick: 0, is_maxi: 0, is_block: 1 } }] },
      { key: 'skins', label: 'Thickness', type: 'select', default: 1, options: [{ label: 'Single skin', value: 1 }, { label: 'Double skin (one brick thick)', value: 2 }] },
      { key: 'area', label: 'Wall area (net)', type: 'calc', unit: 'm²', formula: 'max(length * height - openings, 0)' }
    ],
    lines: [
      { label: 'Stock bricks', formula: 'area * per_m2 * skins * is_brick', unit: 'bricks', waste_pct: 5, match: 'brick' },
      { label: 'Maxi bricks', formula: 'area * per_m2 * skins * is_maxi', unit: 'bricks', waste_pct: 5, match: 'maxi brick' },
      { label: 'Concrete blocks 140 mm', formula: 'area * per_m2 * skins * is_block', unit: 'blocks', waste_pct: 5, match: 'block' },
      { label: 'Cement 50 kg', formula: 'area * cem_m2 * skins', unit: 'bags', waste_pct: 5, match: 'cement' },
      { label: 'Building sand', formula: 'area * sand_m2 * skins', unit: 'm³', waste_pct: 10, round_to: 0.5, match: 'sand' },
      { label: 'Brickforce (20 m roll)', formula: 'length * ceil(height / course / 4) * skins', unit: 'm', pack_size: 20, match: 'brickforce' },
      { kind: 'labour', label: 'Bricklaying', formula: 'area * skins', unit: 'm²', round_to: 0.1 }
    ]
  },
  {
    key: 'b_slab', industry: 'building', name: 'Concrete slab, floor or foundation',
    description: 'Length × width × thickness → cement, sand, stone, mesh, plastic and labour.',
    notes: 'Mix per m³ of concrete with 19 mm stone: 15 MPa about 5.5 bags cement + 0.75 m³ sand + 0.75 m³ stone; 25 MPa 7 bags + 0.65 + 0.65; 30 MPa 8.5 bags + 0.6 + 0.6. Mesh ref 193 sheet 6 × 2.4 m covers about 12.6 m² after overlaps.',
    inputs: [
      { key: 'length', label: 'Length', type: 'number', unit: 'm', default: 6, min: 0, step: 0.1 },
      { key: 'width', label: 'Width', type: 'number', unit: 'm', default: 4, min: 0, step: 0.1 },
      { key: 'thickness', label: 'Thickness', type: 'number', unit: 'mm', default: 100, min: 50, step: 5 },
      { key: 'mpa', label: 'Strength', type: 'select', default: 25, options: [
        { label: '15 MPa (paths, blinding)', value: 15, vars: { cem: 5.5, sand: 0.75, stone: 0.75 } },
        { label: '25 MPa (floors, foundations)', value: 25, vars: { cem: 7, sand: 0.65, stone: 0.65 } },
        { label: '30 MPa (driveways, heavy use)', value: 30, vars: { cem: 8.5, sand: 0.6, stone: 0.6 } }] },
      yesNo('mesh', 'Reinforcing mesh'), yesNo('dpc', 'Plastic (DPM) under the slab'),
      { key: 'area', label: 'Area', type: 'calc', unit: 'm²', formula: 'length * width' },
      { key: 'volume', label: 'Concrete', type: 'calc', unit: 'm³', formula: 'length * width * thickness / 1000' }
    ],
    lines: [
      { label: 'Cement 50 kg', formula: 'volume * cem', unit: 'bags', waste_pct: 5, match: 'cement' },
      { label: 'River / concrete sand', formula: 'volume * sand', unit: 'm³', waste_pct: 10, round_to: 0.5, match: 'sand' },
      { label: 'Stone 19 mm', formula: 'volume * stone', unit: 'm³', waste_pct: 10, round_to: 0.5, match: 'stone' },
      { label: 'Mesh ref 193 (6 × 2.4 m)', formula: 'area / 12.6 * mesh', unit: 'sheets', match: 'mesh' },
      { label: 'Plastic DPM 250 micron', formula: 'area * 1.1 * dpc', unit: 'm²', match: 'plastic' },
      { kind: 'labour', label: 'Concrete work', formula: 'volume', unit: 'm³', round_to: 0.1 }
    ]
  },
  {
    key: 'b_plaster', industry: 'building', name: 'Plastering',
    description: 'Wall area and thickness → cement, plaster sand and labour.',
    notes: 'Plaster 1 cement : 5 sand, about 6 bags cement and 1.1 m³ sand per m³ of plaster; 25% extra for bulking and uneven walls.',
    inputs: [
      { key: 'area', label: 'Wall area to plaster', type: 'number', unit: 'm²', default: 50, min: 0, step: 1 },
      { key: 'thickness', label: 'Thickness', type: 'number', unit: 'mm', default: 15, min: 5, step: 1 },
      { key: 'mortar', label: 'Plaster', type: 'calc', unit: 'm³', formula: 'area * thickness / 1000 * 1.25' }
    ],
    lines: [
      { label: 'Cement 50 kg', formula: 'mortar * 6', unit: 'bags', waste_pct: 5, match: 'cement' },
      { label: 'Plaster sand', formula: 'mortar * 1.1', unit: 'm³', round_to: 0.5, match: 'plaster sand' },
      { kind: 'labour', label: 'Plastering', formula: 'area', unit: 'm²' }
    ]
  },
  {
    key: 'b_paint', industry: 'building', name: 'Painting walls and ceilings',
    description: 'Area and coats → paint in 20 L and 5 L tins (the cheapest mix), undercoat, rollers and labour.',
    notes: 'PVA covers about 8 m² per litre per coat; undercoat / primer about 10 m² per litre. One roller set per 60 m².',
    inputs: [
      { key: 'area', label: 'Area to paint', type: 'number', unit: 'm²', default: 80, min: 0, step: 1 },
      { key: 'coats', label: 'Coats', type: 'number', unit: '', default: 2, min: 1, max: 4, step: 1 },
      yesNo('primer', 'Undercoat / primer first'),
      { key: 'litres', label: 'Paint needed', type: 'calc', unit: 'L', formula: 'area * coats / 8 * 1.05' },
      { key: 'primer_l', label: 'Undercoat needed', type: 'calc', unit: 'L', formula: 'area / 10 * primer' }
    ],
    lines: [
      { label: 'PVA paint 20 L', formula: 'floor(litres / 20) + if(litres - 20 * floor(litres / 20) > 12, 1, 0)', unit: 'tins', match: 'paint 20' },
      { label: 'PVA paint 5 L', formula: 'if(litres - 20 * floor(litres / 20) > 12, 0, ceil((litres - 20 * floor(litres / 20)) / 5))', unit: 'tins', match: 'paint 5' },
      { label: 'Undercoat 5 L', formula: 'ceil(primer_l / 5)', unit: 'tins', match: 'undercoat' },
      { label: 'Roller and tray set', formula: 'ceil(area / 60)', unit: 'sets', match: 'roller' },
      { kind: 'labour', label: 'Painting', formula: 'area * coats', unit: 'm² per coat' }
    ]
  },
  {
    key: 'b_roof', industry: 'building', name: 'Roof sheeting (IBR / corrugated)',
    description: 'Roof length and rafter length → sheeting metres, ridge capping, screws, purlins and labour.',
    notes: 'IBR sheet covers 0.686 m width, corrugated 0.762 m. Sheets run from eaves to ridge plus 0.1 m. Purlins every 1.2 m, sold in 6.6 m lengths. 6 roof screws per m². Ridge capping 1.8 m pieces with 0.1 m overlap.',
    inputs: [
      { key: 'length', label: 'Roof length (along the ridge)', type: 'number', unit: 'm', default: 10, min: 0, step: 0.1 },
      { key: 'rafter', label: 'Rafter length (eaves to ridge)', type: 'number', unit: 'm', default: 4, min: 0, step: 0.1 },
      { key: 'sides', label: 'Roof shape', type: 'select', default: 2, options: [{ label: 'Gable (two sides)', value: 2 }, { label: 'Lean-to (one side)', value: 1 }] },
      { key: 'cover', label: 'Sheet profile', type: 'select', default: 0.686, options: [{ label: 'IBR (686 mm cover)', value: 0.686 }, { label: 'Corrugated (762 mm cover)', value: 0.762 }] },
      { key: 'sheets', label: 'Sheets', type: 'calc', unit: 'sheets', formula: 'ceil(length / cover) * sides' },
      { key: 'area', label: 'Roof area', type: 'calc', unit: 'm²', formula: 'length * rafter * sides' }
    ],
    lines: [
      { label: 'Roof sheeting (per metre)', formula: 'sheets * (rafter + 0.1)', unit: 'm', round_to: 0.1, match: 'ibr' },
      { label: 'Ridge capping 1.8 m', formula: 'if(sides == 2, ceil(length / 1.7), 0)', unit: 'pieces', match: 'ridge' },
      { label: 'Roof screws', formula: 'area * 6', unit: 'screws', waste_pct: 5, round_to: 10, match: 'roof screw' },
      { label: 'Purlins 38×50 (6.6 m)', formula: '(ceil(rafter / 1.2) + 1) * length * sides', unit: 'm', pack_size: 6.6, waste_pct: 5, match: 'purlin' },
      { kind: 'labour', label: 'Roofing', formula: 'area', unit: 'm²' }
    ]
  },
  {
    key: 'b_tiles', industry: 'building', name: 'Floor or wall tiling',
    description: 'Area → tile boxes, adhesive, grout, spacers and labour.',
    notes: 'Adhesive 20 kg bag about 4 m²; grout 5 kg about 10 m² (large tiles, 3 mm joints); 10% extra tiles for cutting (15% for diagonal laying).',
    inputs: [
      { key: 'area', label: 'Area to tile', type: 'number', unit: 'm²', default: 20, min: 0, step: 0.5 },
      { key: 'box', label: 'Tile box covers', type: 'number', unit: 'm²', default: 1.44, min: 0.1, step: 0.01 },
      { key: 'pattern', label: 'Laying', type: 'select', default: 10, options: [{ label: 'Straight', value: 10 }, { label: 'Diagonal / herringbone', value: 15 }] }
    ],
    lines: [
      { label: 'Tiles (boxes)', formula: 'area * (1 + pattern / 100) / box', unit: 'boxes', match: 'tile' },
      { label: 'Tile adhesive 20 kg', formula: 'area / 4', unit: 'bags', match: 'adhesive' },
      { label: 'Grout 5 kg', formula: 'area / 10', unit: 'bags', match: 'grout' },
      { label: 'Tile spacers (bag)', formula: 'ceil(area / 15)', unit: 'bags', match: 'spacer' },
      { kind: 'labour', label: 'Tiling', formula: 'area', unit: 'm²' }
    ]
  },
  {
    key: 'b_fence', industry: 'building', name: 'Diamond-mesh fence',
    description: 'Fence length and height → mesh rolls, poles, straining wire, cement and labour.',
    notes: 'Poles every 3 m plus one per gate side; mesh in 20 m rolls; 2 rows of straining wire for 1.2 m, 3 rows for 1.8 m; about ⅓ bag of cement per pole.',
    inputs: [
      { key: 'length', label: 'Fence length', type: 'number', unit: 'm', default: 60, min: 0, step: 1 },
      { key: 'height', label: 'Height', type: 'select', default: 1.8, options: [{ label: '1.2 m', value: 1.2, vars: { rows: 2 } }, { label: '1.8 m', value: 1.8, vars: { rows: 3 } }] },
      { key: 'gates', label: 'Gates', type: 'number', unit: '', default: 1, min: 0, step: 1 },
      { key: 'poles', label: 'Poles', type: 'calc', unit: 'poles', formula: 'ceil(length / 3) + 1 + gates' }
    ],
    lines: [
      { label: 'Diamond mesh roll (20 m)', formula: 'length', unit: 'm', pack_size: 20, waste_pct: 3, match: 'mesh' },
      { label: 'Fence poles', formula: 'poles', unit: 'poles', match: 'pole' },
      { label: 'Straining wire', formula: 'length * rows', unit: 'm', waste_pct: 5, match: 'straining wire' },
      { label: 'Binding wire (roll)', formula: 'ceil(length / 50)', unit: 'rolls', match: 'binding wire' },
      { label: 'Cement 50 kg', formula: 'poles / 3', unit: 'bags', match: 'cement' },
      { kind: 'labour', label: 'Fencing', formula: 'length', unit: 'm' }
    ]
  },

  // ================================================================ workshops & manufacturing
  {
    key: 'w_burglar', industry: 'workshop', name: 'Burglar bars / security gate',
    description: 'Opening size and number of units → steel bar, flat bar frame, welding rods, paint and labour.',
    notes: 'Bars sold in 6 m lengths; vertical bars at the chosen spacing, a horizontal bar every 600 mm; frame in 25×5 flat bar; one 2.5 mm rod packet per 10 units; 1 L red oxide per 4 units.',
    inputs: [
      { key: 'width', label: 'Width', type: 'number', unit: 'mm', default: 1200, min: 100, step: 10 },
      { key: 'height', label: 'Height', type: 'number', unit: 'mm', default: 1000, min: 100, step: 10 },
      { key: 'units', label: 'How many', type: 'number', unit: '', default: 4, min: 1, step: 1 },
      { key: 'spacing', label: 'Bar spacing', type: 'number', unit: 'mm', default: 125, min: 80, step: 5 },
      { key: 'bars_m', label: 'Bar', type: 'calc', unit: 'm', formula: 'units * ((ceil(width / spacing) - 1) * height + (ceil(height / 600) + 1) * width) / 1000' }
    ],
    lines: [
      { label: '12 mm square bar (6 m)', formula: 'bars_m', unit: 'm', pack_size: 6, waste_pct: 5, match: 'square bar' },
      { label: 'Flat bar 25×5 (6 m)', formula: 'units * 2 * (width + height) / 1000', unit: 'm', pack_size: 6, waste_pct: 5, match: 'flat bar' },
      { label: 'Welding rods 2.5 mm (packet)', formula: 'ceil(units / 10)', unit: 'packets', match: 'welding rod' },
      { label: 'Red oxide primer 1 L', formula: 'ceil(units / 4)', unit: 'tins', match: 'red oxide' },
      { kind: 'labour', label: 'Making and fitting', formula: 'units', unit: 'units' }
    ]
  },
  {
    key: 'w_cupboards', industry: 'workshop', name: 'Kitchen cupboards / built-in units',
    description: 'Running metres of base and wall units → boards, edging, worktop, hinges, handles and labour.',
    notes: 'Melamine 16 mm board 2 750 × 1 830: about 1.1 boards per metre of base units, 0.7 per metre of wall units. Two doors per metre, 2 hinges per door. Worktop in 3.6 m lengths.',
    inputs: [
      { key: 'base', label: 'Base units', type: 'number', unit: 'm', default: 3, min: 0, step: 0.1 },
      { key: 'wall', label: 'Wall units', type: 'number', unit: 'm', default: 2, min: 0, step: 0.1 },
      { key: 'doors', label: 'Doors', type: 'calc', unit: 'doors', formula: 'ceil((base + wall) * 2)' }
    ],
    lines: [
      { label: 'Melamine board 16 mm', formula: 'base * 1.1 + wall * 0.7', unit: 'boards', waste_pct: 5, match: 'melamine' },
      { label: 'Edging tape', formula: '(base + wall) * 6', unit: 'm', waste_pct: 10, match: 'edging' },
      { label: 'Worktop (3.6 m)', formula: 'base', unit: 'm', pack_size: 3.6, match: 'worktop' },
      { label: 'Hinges', formula: 'doors * 2', unit: 'hinges', match: 'hinge' },
      { label: 'Handles', formula: 'doors', unit: 'handles', match: 'handle' },
      { label: 'Screws (box)', formula: 'ceil((base + wall) / 3)', unit: 'boxes', match: 'screw' },
      { kind: 'labour', label: 'Making and installing', formula: 'base + wall', unit: 'm', round_to: 0.1 }
    ]
  },
  {
    key: 'w_bakery', industry: 'workshop', name: 'Bread batch',
    description: 'Number of loaves → flour, yeast, salt, sugar, fat, bags and baking.',
    notes: '600 g loaf about 0.36 kg flour; baker\'s percentages on flour: yeast 1.5%, salt 2%, sugar 4%, fat 3%. Flour in 12.5 kg bags.',
    inputs: [
      { key: 'loaves', label: 'Loaves', type: 'number', unit: '', default: 100, min: 1, step: 1 },
      { key: 'kind', label: 'Bread', type: 'select', default: 1, options: [{ label: 'White', value: 1, vars: { white: 1, brown: 0 } }, { label: 'Brown', value: 2, vars: { white: 0, brown: 1 } }] },
      { key: 'flour', label: 'Flour', type: 'calc', unit: 'kg', formula: 'loaves * 0.36' }
    ],
    lines: [
      { label: 'White bread flour 12.5 kg', formula: 'flour * white', unit: 'kg', pack_size: 12.5, waste_pct: 2, match: 'white flour' },
      { label: 'Brown bread flour 12.5 kg', formula: 'flour * brown', unit: 'kg', pack_size: 12.5, waste_pct: 2, match: 'brown flour' },
      { label: 'Instant yeast 500 g', formula: 'flour * 0.015', unit: 'kg', pack_size: 0.5, match: 'yeast' },
      { label: 'Salt 1 kg', formula: 'flour * 0.02', unit: 'kg', pack_size: 1, match: 'salt' },
      { label: 'Sugar 2 kg', formula: 'flour * 0.04', unit: 'kg', pack_size: 2, match: 'sugar' },
      { label: 'Baking fat / oil (kg)', formula: 'flour * 0.03', unit: 'kg', pack_size: 1, match: 'fat' },
      { label: 'Bread bags', formula: 'loaves', unit: 'bags', waste_pct: 2, match: 'bread bag' },
      { kind: 'labour', label: 'Baking (labour and energy)', formula: 'loaves', unit: 'loaves' }
    ]
  },

  // ================================================================ catering & events
  {
    key: 'c_event', industry: 'catering', name: 'Event catering per guest',
    description: 'Number of guests and portion size → pap / rice, meat, vegetables, oil, drinks, disposables and staff.',
    notes: 'Per guest (standard portions): maize meal 150 g, rice 80 g, meat 250 g, chicken 250 g, vegetables and salads 250 g, oil 20 ml, 0.75 L soft drink, 0.5 L water, 1.1 plates and 2 serviettes. One cook per 50 guests, one server per 25.',
    inputs: [
      { key: 'guests', label: 'Guests', type: 'number', unit: '', default: 100, min: 1, step: 1 },
      { key: 'portion', label: 'Portions', type: 'select', default: 1, options: [{ label: 'Light', value: 0.8 }, { label: 'Standard', value: 1 }, { label: 'Generous', value: 1.25 }] },
      { key: 'meat_kind', label: 'Meat', type: 'select', default: 3, options: [
        { label: 'Beef only', value: 1, vars: { beef: 1, chicken: 0 } }, { label: 'Chicken only', value: 2, vars: { beef: 0, chicken: 1 } }, { label: 'Beef and chicken', value: 3, vars: { beef: 0.6, chicken: 0.6 } }] },
      yesNo('disposables', 'Disposable plates and serviettes'),
      { key: 'g', label: 'Portions to cook', type: 'calc', unit: '', formula: 'guests * portion' }
    ],
    lines: [
      { label: 'Maize meal 12.5 kg', formula: 'g * 0.15', unit: 'kg', pack_size: 12.5, match: 'maize meal' },
      { label: 'Rice 10 kg', formula: 'g * 0.08', unit: 'kg', pack_size: 10, match: 'rice' },
      { label: 'Beef (stewing)', formula: 'g * 0.25 * beef', unit: 'kg', round_to: 0.5, match: 'beef' },
      { label: 'Chicken pieces', formula: 'g * 0.25 * chicken', unit: 'kg', round_to: 0.5, match: 'chicken' },
      { label: 'Vegetables and salads', formula: 'g * 0.25', unit: 'kg', round_to: 0.5, match: 'vegetable' },
      { label: 'Cooking oil 5 L', formula: 'g * 0.02', unit: 'L', pack_size: 5, match: 'cooking oil' },
      { label: 'Soft drinks 2 L', formula: 'guests * 0.75', unit: 'L', pack_size: 2, match: '2l' },
      { label: 'Water 500 ml', formula: 'guests', unit: 'bottles', match: 'water' },
      { label: 'Disposable plates (50)', formula: 'guests * 1.1 * disposables', unit: 'plates', pack_size: 50, match: 'plate' },
      { label: 'Serviettes (100)', formula: 'guests * 2 * disposables', unit: 'serviettes', pack_size: 100, match: 'serviette' },
      { kind: 'labour', label: 'Cooks', formula: 'ceil(guests / 50)', unit: 'cooks' },
      { kind: 'labour', label: 'Serving staff', formula: 'ceil(guests / 25)', unit: 'staff' }
    ]
  },
  {
    key: 'c_setup', industry: 'catering', name: 'Event set-up: tents, chairs and tables',
    description: 'Guests and seating → tents, chairs, tables, cloths, delivery and set-up.',
    notes: 'Banquet seating about 1.2 m² per guest (round tables of 8), theatre rows about 0.8 m². Tent 10 × 20 m = 200 m². Table cloth per table.',
    inputs: [
      { key: 'guests', label: 'Guests', type: 'number', unit: '', default: 150, min: 1, step: 1 },
      { key: 'layout', label: 'Seating', type: 'select', default: 1.2, options: [{ label: 'At tables (banquet)', value: 1.2, vars: { tables_on: 1 } }, { label: 'Rows of chairs (church, meeting)', value: 0.8, vars: { tables_on: 0 } }] },
      { key: 'tent_m2', label: 'Tent size', type: 'number', unit: 'm²', default: 200, min: 10, step: 10 },
      { key: 'km', label: 'Distance to the venue', type: 'number', unit: 'km', default: 20, min: 0, step: 1 }
    ],
    lines: [
      { kind: 'other', label: 'Tent hire', formula: 'guests * layout / tent_m2', unit: 'tents' },
      { kind: 'other', label: 'Chair hire', formula: 'guests', unit: 'chairs' },
      { kind: 'other', label: 'Table hire (seats 8)', formula: 'ceil(guests / 8) * tables_on', unit: 'tables' },
      { kind: 'other', label: 'Table cloths', formula: 'ceil(guests / 8) * tables_on', unit: 'cloths' },
      { kind: 'other', label: 'Delivery (per km, both ways)', formula: 'km * 2', unit: 'km' },
      { kind: 'labour', label: 'Setting up and taking down', formula: '1', unit: 'event' }
    ]
  },
  {
    key: 'c_drinks', industry: 'catering', name: 'Drinks for a party',
    description: 'Guests and hours → soft drinks, beer, water, ice and cups.',
    notes: 'Two drinks per guest in the first hour, one per hour after that. Share of beer is what you choose; ice 0.5 kg per guest; three cups per guest.',
    inputs: [
      { key: 'guests', label: 'Guests', type: 'number', unit: '', default: 80, min: 1, step: 1 },
      { key: 'hours', label: 'Hours', type: 'number', unit: 'h', default: 4, min: 1, step: 1 },
      { key: 'beer_pct', label: 'Share of beer', type: 'number', unit: '%', default: 40, min: 0, max: 100, step: 5 },
      { key: 'drinks', label: 'Drinks', type: 'calc', unit: 'drinks', formula: 'guests * (2 + max(hours - 1, 0))' }
    ],
    lines: [
      { label: 'Beer 340 ml (24-case)', formula: 'drinks * beer_pct / 100', unit: 'bottles', pack_size: 24, match: 'lager' },
      { label: 'Soft drinks 2 L', formula: 'drinks * (1 - beer_pct / 100) * 0.33', unit: 'L', pack_size: 2, match: '2l' },
      { label: 'Water 500 ml', formula: 'guests', unit: 'bottles', match: 'water' },
      { label: 'Ice 5 kg', formula: 'guests * 0.5', unit: 'kg', pack_size: 5, match: 'ice' },
      { label: 'Cups (50)', formula: 'guests * 3', unit: 'cups', pack_size: 50, match: 'cup' }
    ]
  },

  // ================================================================ printing, signage & tailoring
  {
    key: 'p_banner', industry: 'printing', name: 'PVC banner / vinyl print',
    description: 'Size and quantity → banner material, printing per m², eyelets, design.',
    notes: '10% extra material for bleed and hems; eyelets every 0.5 m around the edge.',
    inputs: [
      { key: 'width', label: 'Width', type: 'number', unit: 'm', default: 3, min: 0.1, step: 0.1 },
      { key: 'height', label: 'Height', type: 'number', unit: 'm', default: 1, min: 0.1, step: 0.1 },
      { key: 'qty', label: 'How many', type: 'number', unit: '', default: 1, min: 1, step: 1 },
      yesNo('design', 'We do the design', 0),
      { key: 'area', label: 'Print area', type: 'calc', unit: 'm²', formula: 'width * height * qty' }
    ],
    lines: [
      { label: 'PVC banner material', formula: 'area', unit: 'm²', waste_pct: 10, round_to: 0.1, match: 'banner' },
      { label: 'Eyelets', formula: 'qty * ceil(2 * (width + height) / 0.5)', unit: 'eyelets', match: 'eyelet' },
      { kind: 'other', label: 'Printing', formula: 'area', unit: 'm²', round_to: 0.1 },
      { kind: 'labour', label: 'Design', formula: 'design', unit: 'design' }
    ]
  },
  {
    key: 'p_sign', industry: 'printing', name: 'Signboard (ACP / Chromadek) with vinyl',
    description: 'Sign size and quantity → boards, vinyl, steel frame and fitting.',
    notes: 'Boards 2 440 × 1 220; a sign larger than one board is joined; vinyl with 15% extra; frame in 25×25 square tubing (6 m lengths) around the edge plus a centre brace.',
    inputs: [
      { key: 'width', label: 'Width', type: 'number', unit: 'm', default: 2.4, min: 0.1, step: 0.05 },
      { key: 'height', label: 'Height', type: 'number', unit: 'm', default: 1.2, min: 0.1, step: 0.05 },
      { key: 'qty', label: 'How many', type: 'number', unit: '', default: 1, min: 1, step: 1 },
      yesNo('frame', 'Steel frame')
    ],
    lines: [
      { label: 'ACP / Chromadek board 2440×1220', formula: 'qty * ceil(width / 2.44) * ceil(height / 1.22)', unit: 'boards', match: 'acp' },
      { label: 'Printed / cut vinyl', formula: 'width * height * qty', unit: 'm²', waste_pct: 15, round_to: 0.1, match: 'vinyl' },
      { label: 'Square tube 25×25 (6 m)', formula: 'qty * (2 * (width + height) + height) * frame', unit: 'm', pack_size: 6, waste_pct: 5, match: 'square tube' },
      { kind: 'labour', label: 'Making and fitting', formula: 'qty', unit: 'signs' }
    ]
  },
  {
    key: 'p_print', industry: 'printing', name: 'Flyers, business cards and posters (digital print)',
    description: 'Item, quantity and sides → sheets of paper, print clicks, cutting and design.',
    notes: 'Items per SRA3 sheet: business cards 21, A6 8, A5 4, A4 2, A3 1. 5% extra sheets for set-up. Paper in packs of 250.',
    inputs: [
      { key: 'qty', label: 'Quantity', type: 'number', unit: '', default: 500, min: 1, step: 1 },
      { key: 'item', label: 'Item', type: 'select', default: 21, options: [
        { label: 'Business cards (90×55)', value: 21, vars: { cards: 1 } }, { label: 'A6 flyers', value: 8, vars: { cards: 0 } }, { label: 'A5 flyers', value: 4, vars: { cards: 0 } },
        { label: 'A4 flyers / letters', value: 2, vars: { cards: 0 } }, { label: 'A3 posters', value: 1, vars: { cards: 0 } }] },
      { key: 'sides', label: 'Printed sides', type: 'select', default: 2, options: [{ label: 'One side', value: 1 }, { label: 'Both sides', value: 2 }] },
      yesNo('design', 'We do the design', 0),
      { key: 'sheets', label: 'Sheets', type: 'calc', unit: 'SRA3', formula: 'ceil(qty / item * 1.05)' }
    ],
    lines: [
      { label: 'Board 350 g SRA3 (250)', formula: 'sheets * cards', unit: 'sheets', pack_size: 250, match: '350' },
      { label: 'Paper 150 g SRA3 (250)', formula: 'sheets * (1 - cards)', unit: 'sheets', pack_size: 250, match: '150' },
      { kind: 'other', label: 'Print clicks', formula: 'sheets * sides', unit: 'clicks' },
      { kind: 'labour', label: 'Cutting and finishing', formula: 'sheets', unit: 'sheets' },
      { kind: 'labour', label: 'Design', formula: 'design', unit: 'design' }
    ]
  },
  {
    key: 't_garments', industry: 'printing', name: 'Garments and uniforms (tailoring)',
    description: 'Garment, size and quantity → fabric, lining, buttons, zips, thread, interfacing and making (CMT).',
    notes: 'Fabric 150 cm wide, metres per adult garment: shirt 1.6, trousers 1.3, skirt 1.0, dress 2.5, blazer 1.8 (+1.5 lining), overall 3.0. Children about 0.7 ×, plus sizes 1.25 ×. One thread cone per 12 garments.',
    inputs: [
      { key: 'qty', label: 'How many', type: 'number', unit: '', default: 30, min: 1, step: 1 },
      { key: 'garment', label: 'Garment', type: 'select', default: 1, options: [
        { label: 'Shirt / blouse', value: 1, vars: { fabric: 1.6, lining: 0, buttons: 8, zips: 0, interfacing: 0.3 } },
        { label: 'Trousers', value: 2, vars: { fabric: 1.3, lining: 0, buttons: 1, zips: 1, interfacing: 0.1 } },
        { label: 'Skirt', value: 3, vars: { fabric: 1.0, lining: 0, buttons: 1, zips: 1, interfacing: 0.1 } },
        { label: 'Dress', value: 4, vars: { fabric: 2.5, lining: 0, buttons: 0, zips: 1, interfacing: 0.2 } },
        { label: 'Blazer / jacket', value: 5, vars: { fabric: 1.8, lining: 1.5, buttons: 3, zips: 0, interfacing: 0.8 } },
        { label: 'Overall / work suit', value: 6, vars: { fabric: 3.0, lining: 0, buttons: 0, zips: 1, interfacing: 0.1 } }] },
      { key: 'size', label: 'Sizes', type: 'select', default: 1, options: [{ label: 'Children', value: 0.7 }, { label: 'Adults', value: 1 }, { label: 'Plus sizes', value: 1.25 }] }
    ],
    lines: [
      { label: 'Fabric 150 cm wide', formula: 'qty * fabric * size', unit: 'm', waste_pct: 5, round_to: 0.5, match: 'fabric' },
      { label: 'Lining', formula: 'qty * lining * size', unit: 'm', waste_pct: 5, round_to: 0.5, match: 'lining' },
      { label: 'Buttons', formula: 'qty * buttons', unit: 'buttons', waste_pct: 5, match: 'button' },
      { label: 'Zips', formula: 'qty * zips', unit: 'zips', match: 'zip' },
      { label: 'Fusible interfacing', formula: 'qty * interfacing * size', unit: 'm', round_to: 0.5, match: 'interfacing' },
      { label: 'Thread cone', formula: 'ceil(qty / 12)', unit: 'cones', match: 'thread' },
      { kind: 'labour', label: 'Making (cut, make, trim)', formula: 'qty', unit: 'garments' }
    ]
  }
];

module.exports = { INDUSTRIES, TEMPLATES };
