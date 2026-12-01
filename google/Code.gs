/**
 * FindFlat — Google Form → one Google Sheet (a tab per month) → website.
 *
 *   Form submit  → row copied into this month's tab (e.g. "2026-11") with a code like FF-2611-007, Status = Pending
 *   Status → Approved (dropdown in the sheet) → photos made viewable, flat appears on the website within ~5 min
 *   Status → On hold / Rented → website shows it as on hold / takes it off the lists
 *   Website  → GET  this script's web-app URL for approved listings (public columns only)
 *            → POST enquiries / reports / alerts, which land in the "Leads" tab
 *
 * Paste this whole file into Extensions → Apps Script of the spreadsheet (replacing the old code), save, run setup(),
 * then Deploy → Manage deployments → edit the web app → Version: New version → Deploy (the URL stays the same).
 *
 * v3 (Nov 2026): reads the "BHP – Rental Flat Listing Submission" form (combined "Tower – Flat Number" and
 * "Floor Level (12/20)" answers, free-text gated community, 2.5 BHK, Availability, Furnishing Inventory, Agent Code,
 * Facing). Month-tab columns are found BY HEADER NAME, so columns can be removed or moved without breaking anything.
 */

/* ============================== settings ============================== */

const CONFIG = {
  /**
   * Who gets an email for every new form entry and website lead (comma separated).
   * Set the full list privately in Apps Script → Project Settings → Script properties → NOTIFY_EMAILS
   * (this file is in a public repository, so personal addresses are not written here).
   */
  get notifyEmails() {
    return PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAILS') || 'besthouseproperties@gmail.com';
  },
  /** A listing not re-confirmed for this many days is listed in the morning reminder (website shows it as "not recently confirmed"). */
  freshDays: 7,
};

const TZ = 'Asia/Kolkata';
const STATUS = { PENDING: 'Pending', APPROVED: 'Approved', HOLD: 'On hold', RENTED: 'Rented', REJECTED: 'Rejected' };
/** Statuses the website can see (rented stays reachable so shared links don't dead-end). */
const PUBLIC_STATUS = { Approved: 'available', 'On hold': 'on_hold', Rented: 'rented' };
const SOCIETIES_TAB = 'Societies';
const LEADS_TAB = 'Leads';
const MONTH_TAB = /^\d{4}-\d{2}$/;
const CACHE_KEY = 'listings-v3';

const FACINGS = ['East', 'West', 'North', 'South', 'North-East', 'North-West', 'South-East', 'South-West'];
const AMENITIES = ['clubhouse', 'pool', 'gym', 'kidsPlay', 'garden', 'security', 'powerBackup', 'indoorGames', 'gatedCommunity',
  'cctv', 'lift', 'parking', 'joggingTrack', 'tennis', 'temple', 'waterSupply'];

/* ============================== the form ============================== */

/**
 * The form's questions, exactly as titled in the form (matching ignores case, spaces and dashes).
 * If you rename a question in the form, change its title here too.
 */
const Q = {
  agentCode: 'Agent Code',
  photos: 'Flat Photos',
  society: 'Gated Community Name & Location',
  newSociety: 'Society not in the list? Type its name & location',
  newSocietyMap: 'New society Google Maps link',
  towerFlat: 'Tower – Flat Number',
  ownerName: 'Owner Name',
  ownerPhone: 'Owner Contact Number',
  bhk: 'BHK',
  area: 'Flat Area (SFT)',
  floorLevel: 'Floor Level',
  facing: 'Facing',
  bathrooms: 'Bathrooms',
  balconies: 'Balconies',
  furnishing: 'Furnishing Type',
  inventory: 'Furnishing Inventory Details',
  rent: 'Monthly Rent',
  maintenance: 'Maintenance Charges',
  availability: 'Availability',
  availableFrom: 'Available From',
  tenants: 'Tenant Preference',
  pets: 'Pets Allowed',
  sideNote: 'Side Note',
  video: 'YouTube Link of the Flat',
};

/** Last choice of the society dropdown — the agent then types the name in the question below it. */
const OTHER_SOCIETY = 'Other (not in list)';

/** Form Availability answer → value the website understands. "Occupied" flats are never shown on the website. */
const AVAILABILITY = { 'Available Now': 'now', 'Available Soon': 'soon', 'Occupied': 'occupied', 'Available from Specific Date': 'date' };

/* ============================== month-tab columns ============================== */

/**
 * Month-tab columns, in the order a NEW tab gets them. Existing tabs are read by header name, so the order there
 * doesn't matter; a column missing from an old tab is added at its right-hand end. Other columns in a tab
 * (e.g. "BHP Property ID" / "BHP Status" written by BHP Admin's import) are left untouched.
 * `priv` columns never leave the sheet.
 */
const COLUMNS = [
  { key: 'code', col: 'Code' },
  { key: 'status', col: 'Status' },
  { key: 'submittedAt', col: 'Submitted At' },
  { key: 'submittedBy', col: 'Submitted By', priv: true },
  { key: 'agentCode', col: 'Agent Code', priv: true },
  { key: 'society', col: 'Society' },
  { key: 'newSociety', col: 'New Society' },
  { key: 'newSocietyMap', col: 'New Society Map' },
  { key: 'tower', col: 'Tower', priv: true },
  { key: 'flatNo', col: 'Flat No', priv: true },
  { key: 'bhk', col: 'BHK' },
  { key: 'rent', col: 'Rent' },
  { key: 'maintenance', col: 'Maintenance' },
  { key: 'area', col: 'Area (sq.ft)' },
  { key: 'bathrooms', col: 'Bathrooms' },
  { key: 'balconies', col: 'Balconies' },
  { key: 'floor', col: 'Floor' },
  { key: 'totalFloors', col: 'Total Floors' },
  { key: 'facing', col: 'Facing' },
  { key: 'furnishing', col: 'Furnishing' },
  { key: 'inventory', col: 'Furnishing Inventory' },
  { key: 'tenants', col: 'Tenants' },
  { key: 'availability', col: 'Availability' },
  { key: 'availableFrom', col: 'Available From' },
  { key: 'pets', col: 'Pets' },
  { key: 'description', col: 'Description' },
  { key: 'photos', col: 'Photos' },
  { key: 'floorPlan', col: 'Floor Plan' },
  { key: 'video', col: 'Video' },
  { key: 'ownerName', col: 'Owner Name', priv: true },
  { key: 'ownerPhone', col: 'Owner Phone', priv: true },
  { key: 'notes', col: 'Private Notes', priv: true },
  { key: 'approvedBy', col: 'Approved By', priv: true },
  { key: 'approvedAt', col: 'Approved At' },
  { key: 'lastConfirmed', col: 'Last Confirmed' },
  { key: 'flags', col: 'Flags', priv: true },
];
const COL = Object.fromEntries(COLUMNS.map(c => [c.key, c.col]));   // key → header
/** Old-form columns no longer used. FindFlat → "Remove old columns" deletes them from the month tabs. */
const RETIRED_COLS = ['Deposit', 'Property Age', 'Parking', 'Visited'];

/**
 * Societies-tab columns (order used for a new tab). The tab is read BY HEADER NAME, so columns can be moved; a missing
 * one (e.g. "Map Link" on an older tab) is added at the right. Paste a Google Maps link in Map Link — the script fills
 * Latitude / Longitude from it.
 */
const SOCIETY_COLS = ['ID', 'Name', 'Locality', 'Map Link', 'Builder', 'Pincode', 'Latitude', 'Longitude', 'Acres', 'Towers', 'Units', 'Year', 'Amenities', 'Photos', 'About'];
/** The 8 societies already on the website (their full details live in the site's code). */
const SOCIETY_SEED = [
  ['soc-lakeview', 'Lakeview Heights', 'Gachibowli', 'Sunstone Developers', '500032', 17.4401, 78.3489],
  ['soc-skyline', 'Skyline Residency', 'Kondapur', 'Bluebay Constructions', '500084', 17.4635, 78.3635],
  ['soc-greenmeadows', 'Green Meadows', 'Kokapet', 'Greenline Infra', '500075', 17.3960, 78.3300],
  ['soc-palmgrove', 'Palm Grove Enclave', 'Narsingi', 'Palmera Homes', '500089', 17.3855, 78.3600],
  ['soc-orchid', 'Orchid County', 'Miyapur', 'Orchid Realty', '500049', 17.4960, 78.3570],
  ['soc-royalcrest', 'Royal Crest', 'Kompally', 'Crestline Estates', '500014', 17.5440, 78.4880],
  ['soc-sunrise', 'Sunrise Towers', 'Uppal', 'Dawnview Builders', '500039', 17.4010, 78.5600],
  ['soc-banyan', 'Banyan Woods', 'Tellapur', 'Rootwood Developers', '502032', 17.4630, 78.2850],
];
const LEAD_COLS = ['At', 'Kind', 'Name', 'Phone', 'Listing', 'Details', 'Status'];

/* ============================== one-time setup ============================== */

/**
 * Run from the Apps Script editor after pasting a new version: adds missing columns to the month tabs, adds the
 * "Facing" question to the form if it isn't there, and (re)creates the triggers. Safe to run again.
 */
function setup() {
  const ss = SpreadsheetApp.getActive();
  // Each step runs on its own: one failing (Google sometimes answers "An unknown error has occurred") doesn't stop
  // the others, and the log (View → Execution log) says exactly which step failed.
  const done = [], failed = [];
  const step = (name, fn) => {
    try { fn(); done.push(name); Logger.log('✓ ' + name); }
    catch (err) { failed.push(name); Logger.log('✗ ' + name + ' — ' + (err && err.message || err) + (err && err.stack ? '\n' + err.stack : '')); }
  };

  step('Time zone', () => ss.setSpreadsheetTimeZone(TZ));
  step('Societies tab', () => societiesSheet_());
  step('Leads tab', () => leadsSheet_());
  monthSheets_().forEach(sh => step(`Columns of tab ${sh.getName()}`, () => layout_(sh)));   // adds the new columns to old tabs
  step('This month\'s tab', () => monthSheet_(new Date()));
  step('Triggers (form submit, sheet edit, 9 am reminder)', () => {
    ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
    ScriptApp.newTrigger('onFormSubmit').forSpreadsheet(ss).onFormSubmit().create();
    ScriptApp.newTrigger('onSheetEdit').forSpreadsheet(ss).onEdit().create();
    ScriptApp.newTrigger('morningReminder').timeBased().everyDays(1).atHour(9).inTimezone(TZ).create();
  });
  // Last, and optional: the form already has every question; this only fills in "Facing" if it was ever deleted.
  step('Form check (Facing question)', () => {
    const form = findForm_();
    if (!form) { Logger.log('  No linked form found — skipped.'); return; }
    PropertiesService.getScriptProperties().setProperty('FORM_ID', form.getId());
    ensureFacingQuestion_(form);
  });
  step('Society dropdown in the form (A–Z from the Societies tab)', () => setupSocietyQuestion());
  step('Refresh website cache', () => clearCache());

  Logger.log(failed.length ? `Finished with ${failed.length} problem(s): ${failed.join(', ')}` : 'All done.');
  try { ss.toast(failed.length ? 'Setup: problem with ' + failed.join(', ') + ' — see the execution log.' : 'Setup complete.', 'FindFlat', 10); } catch (e) { /* run from editor */ }
}

/**
 * Troubleshooting: run this first if setup() fails with "An unknown error has occurred".
 * If ping() fails too, the problem is sign-in / authorization (or the V8 runtime setting), not this script.
 */
function ping() {
  Logger.log('Script runs. Spreadsheet: ' + SpreadsheetApp.getActive().getName());
  Logger.log('Running as: ' + (Session.getEffectiveUser().getEmail() || '(hidden)'));
  Logger.log('Month tabs: ' + monthSheets_().map(s => s.getName()).join(', '));
}

/** Only needed for a brand-new spreadsheet with no form yet: creates the form and links it here. */
function createForm() {
  const ss = SpreadsheetApp.getActive();
  const form = FormApp.create('BHP – Rental Flat Listing Submission');
  form.setDescription('Submit accurate and verified rental property details to BHP. Ensure owner details, rent, availability, furnishing and flat information are correct.');
  form.setAllowResponseEdits(false);
  buildQuestions_(form);
  ensureFacingQuestion_(form);
  form.setDestination(FormApp.DestinationType.SPREADSHEET, ss.getId());
  PropertiesService.getScriptProperties().setProperty('FORM_ID', form.getId());
  Logger.log('Form (edit): ' + form.getEditUrl() + '\nForm (share): ' + form.getPublishedUrl());
}

/**
 * Turns the form's society question into a dropdown filled A–Z from the Societies tab, with "Other (not in list)"
 * last and a text question right below it for societies not in the list. Safe to run again.
 * Google Forms has no searchable dropdown; on a computer, typing the first letters jumps to the society.
 */
function setupSocietyQuestion() {
  const form = findForm_();
  if (!form) throw new Error('No form is linked to this spreadsheet.');
  Logger.log(`  Form: "${form.getTitle()}" — ${form.getEditUrl()}`);
  const items = form.getItems();
  const at = title => items.findIndex(i => norm_(i.getTitle()) === norm_(title));
  let i = at(Q.society);
  let list;
  if (i >= 0 && items[i].getType() === FormApp.ItemType.LIST) list = items[i].asListItem();
  else {
    // a text (or other) question can't be changed into a dropdown — add the dropdown in its place, remove the old one
    list = form.addListItem().setTitle(Q.society).setRequired(true);
    if (i >= 0) { form.moveItem(list.getIndex(), i); form.deleteItem(i + 1); }
    else form.moveItem(list.getIndex(), Math.max(0, at(Q.towerFlat)));
  }
  list.setHelpText(`Pick the gated community (A–Z — on a computer, type the first letters to jump). Not listed? Choose "${OTHER_SOCIETY}" and type it below.`);
  const fresh = form.getItems();
  if (!fresh.some(x => norm_(x.getTitle()) === norm_(Q.newSociety))) {
    const t = form.addTextItem().setTitle(Q.newSociety).setHelpText('Only if you chose "' + OTHER_SOCIETY + '". Example: Aparna Zenon – Puppalaguda, Hyderabad');
    form.moveItem(t.getIndex(), list.getIndex() + 1);
  }
  refreshSocietyChoices();
}

/** The dropdown's choices: every society in the Societies tab, A–Z, then "Other (not in list)". */
function societyChoices_() {
  const names = readSocieties_().map(s => s.name).filter(Boolean);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true })).concat(OTHER_SOCIETY);
}

/** Copies the Societies tab into the form's dropdown. Runs by itself when the Societies tab changes; also in the menu. */
function refreshSocietyChoices() {
  const form = findForm_();
  const item = form && form.getItems(FormApp.ItemType.LIST).find(i => norm_(i.getTitle()) === norm_(Q.society));
  if (!item) { Logger.log('Society dropdown not found — run setup first.'); return 0; }
  const choices = societyChoices_();
  item.asListItem().setChoiceValues(choices);
  try { SpreadsheetApp.getActive().toast(`Society list in the form updated (${choices.length - 1} societies).`, 'FindFlat', 4); } catch (e) { /* no UI */ }
  return choices.length - 1;
}

/**
 * The current listing form: of the forms linked to this spreadsheet (and the one saved by an older setup), the one
 * that asks the current questions ("Tower – Flat Number"). An old form that is still linked is never picked over it.
 */
function findForm_() {
  const open = f => { try { return f(); } catch (e) { return null; } };
  const linked = SpreadsheetApp.getActive().getSheets().map(s => s.getFormUrl()).filter(Boolean)
    .map(url => open(() => FormApp.openByUrl(url))).filter(Boolean);
  const id = PropertiesService.getScriptProperties().getProperty('FORM_ID');
  const saved = id ? open(() => FormApp.openById(id)) : null;
  const all = [...linked, saved].filter(Boolean);
  const isCurrent = f => f.getItems().some(i => norm_(i.getTitle()) === norm_(Q.towerFlat));
  return all.find(isCurrent) || linked[0] || saved || null;
}

/** Adds the "Facing" dropdown right after "BHK" if the form doesn't have it yet. */
function ensureFacingQuestion_(form) {
  const items = form.getItems();
  if (items.some(i => norm_(i.getTitle()) === norm_(Q.facing))) return;
  const item = form.addListItem().setTitle(Q.facing).setHelpText('Main door facing.').setChoiceValues(FACINGS);
  const after = items.findIndex(i => norm_(i.getTitle()) === norm_(Q.bhk));
  if (after >= 0) form.moveItem(item.getIndex(), after + 1);
  Logger.log('Added the "Facing" question to the form.');
}

/** Only used by createForm(). "Flat Photos" (file upload) must be added by hand. */
function buildQuestions_(form) {
  const text = (title, help, req) => form.addTextItem().setTitle(title).setHelpText(help || '').setRequired(!!req);
  const choice = (title, choices, req) => form.addMultipleChoiceItem().setTitle(title).setChoiceValues(choices).setRequired(!!req);
  text(Q.agentCode, 'Enter registered Agent Code. If direct to BHP, enter BHP DIRECT.');
  form.addListItem().setTitle(Q.society).setRequired(true).setChoiceValues(societyChoices_());
  text(Q.newSociety, 'Only if you chose "' + OTHER_SOCIETY + '". Example: Aparna Zenon – Puppalaguda, Hyderabad');
  text(Q.towerFlat, 'Example: Tower 3 – Flat 1802', true);
  text(Q.ownerName, 'Enter the full name of the owner.', true);
  text(Q.ownerPhone, 'Enter the 10-digit mobile number.', true);
  choice(Q.bhk, ['2 BHK', '2.5 BHK', '3 BHK', '4 BHK', 'Other'], true);
  text(Q.area, 'Enter flat area in square feet.');
  text(Q.floorLevel, 'Example: 12th Floor (12/20)');
  // Facing is added by ensureFacingQuestion_()
  choice(Q.bathrooms, ['2', '3', '4']);
  choice(Q.balconies, ['1', '2', '3']);
  choice(Q.furnishing, ['Unfurnished', 'Semi-Furnished', 'Fully Furnished']);
  form.addParagraphTextItem().setTitle(Q.inventory).setHelpText('Mention all available furnishing items along with quantities. Example: 3 AC, 3 Geysers, 5 Fans, 2 Beds, 1 Sofa.');
  text(Q.rent, 'Enter monthly rent amount in ₹.', true);
  text(Q.maintenance, 'Enter monthly maintenance amount in ₹.', true);
  choice(Q.availability, Object.keys(AVAILABILITY), true);
  form.addDateItem().setTitle(Q.availableFrom).setHelpText('Enter the date from which the flat will be available, if applicable.');
  choice(Q.tenants, ['Family', 'Bachelor', 'Both'], true);
  choice(Q.pets, ['Yes', 'No', 'Case-by-case']);
  form.addParagraphTextItem().setTitle(Q.sideNote).setHelpText('Enter any additional property information.');
  text(Q.video, 'Paste the YouTube video link of the flat.');
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('FindFlat')
    .addItem('Copy missed form entries', 'copyMissedEntries')
    .addItem('Update society list in the form', 'refreshSocietyChoices')
    .addItem('Fill map locations from Google Maps links', 'fillSocietyLocations')
    .addItem('Re-read blank entries from the form', 'refillBlankEntries')
    .addItem('Mark selected rows as confirmed today', 'confirmSelected')
    .addItem('Refresh website now', 'clearCache')
    .addSeparator()
    .addItem('Remove old columns (Deposit, Property Age, Parking, Visited)', 'removeRetiredColumns')
    .addToUi();
}

/* ============================== tabs & columns ============================== */

function monthSheet_(date) {
  const ss = SpreadsheetApp.getActive();
  const name = Utilities.formatDate(date, TZ, 'yyyy-MM');
  const existing = ss.getSheetByName(name);
  if (existing) { layout_(existing); return existing; }

  const sh = fitColumns_(ss.insertSheet(name, 0), COLUMNS.length);   // newest month first
  const heads = COLUMNS.map(c => c.col);
  sh.getRange(1, 1, 1, heads.length).setValues([heads]).setFontWeight('bold').setBackground('#0c2a4c').setFontColor('#ffffff');
  sh.setFrozenRows(1);
  sh.setFrozenColumns(2);
  const at = key => heads.indexOf(COL[key]) + 1;
  const col = key => sh.getRange(2, at(key), sh.getMaxRows() - 1);
  col('status').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(Object.values(STATUS), true).setAllowInvalid(false).build());
  col('availability').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(Object.keys(AVAILABILITY), true).setAllowInvalid(true).build());
  col('facing').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(FACINGS, true).setAllowInvalid(true).build());
  ['submittedAt', 'approvedAt', 'lastConfirmed'].forEach(k => col(k).setNumberFormat('dd-mmm-yyyy hh:mm'));
  col('availableFrom').setNumberFormat('dd-mmm-yyyy');
  col('ownerPhone').setNumberFormat('@');
  col('flatNo').setNumberFormat('@');

  const body = sh.getRange(2, 1, sh.getMaxRows() - 1, heads.length);
  const tint = (text, bg) => SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(text).setBackground(bg).setRanges([col('status')]).build();
  const flagged = SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(`=$${colLetter_(at('flags'))}2<>""`)
    .setBackground('#fff4e5').setRanges([body]).build();
  sh.setConditionalFormatRules([tint(STATUS.PENDING, '#fff1c2'), tint(STATUS.APPROVED, '#d6f5dd'), tint(STATUS.HOLD, '#e3ecff'),
    tint(STATUS.RENTED, '#e5e7eb'), tint(STATUS.REJECTED, '#fde2e1'), flagged]);
  sh.setColumnWidths(1, heads.length, 120);
  ['description', 'inventory', 'flags'].forEach(k => sh.setColumnWidth(at(k), k === 'flags' ? 300 : 260));
  return sh;
}

/**
 * Where each column is in this tab, by header name: { idx: {key: 0-based col}, width }.
 * Columns this script needs but the tab lacks are added at the right-hand end.
 */
function layout_(sh) {
  const width0 = Math.max(1, sh.getLastColumn());
  const head = sh.getRange(1, 1, 1, width0).getValues()[0].map(h => String(h).trim());
  const find = col => head.findIndex(h => norm_(h) === norm_(col));
  const missing = COLUMNS.filter(c => find(c.col) < 0);
  if (missing.length) {
    let next = head.length;
    while (next > 0 && !head[next - 1]) next--;            // first free column after the last header
    fitColumns_(sh, next + missing.length);
    sh.getRange(1, next + 1, 1, missing.length).setValues([missing.map(c => c.col)])
      .setFontWeight('bold').setBackground('#0c2a4c').setFontColor('#ffffff');
    missing.forEach((c, i) => { head[next + i] = c.col; });
  }
  const idx = Object.fromEntries(COLUMNS.map(c => [c.key, find(c.col)]));
  return { idx, width: Math.max(head.length, ...Object.values(idx).map(i => i + 1)) };
}

/** A row as { key: value }, plus `_raw` (every cell, including columns this script doesn't know) and `_row`. */
function toRec_(L, raw, rowNo) {
  const rec = { _raw: raw, _row: rowNo };
  COLUMNS.forEach(c => { rec[c.key] = raw[L.idx[c.key]]; });
  return rec;
}
function fromRec_(L, rec) {
  const raw = rec._raw ? rec._raw.slice() : Array(L.width).fill('');
  while (raw.length < L.width) raw.push('');
  COLUMNS.forEach(c => { if (rec[c.key] !== undefined) raw[L.idx[c.key]] = rec[c.key]; });
  return raw;
}

function readRows_(sh, L) {
  L = L || layout_(sh);
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, L.width).getValues().map((raw, i) => toRec_(L, raw, i + 2));
}
function readRow_(sh, L, rowNo) { return toRec_(L, sh.getRange(rowNo, 1, 1, L.width).getValues()[0], rowNo); }
function setCell_(sh, L, rowNo, key, value) { sh.getRange(rowNo, L.idx[key] + 1).setValue(value); }

/**
 * Menu: deletes the old-form columns (Deposit, Property Age, Parking, Visited) from every month tab,
 * after showing how many filled cells will be lost.
 */
function removeRetiredColumns() {
  const ui = SpreadsheetApp.getUi();
  const plan = [];
  let filled = 0;
  monthSheets_().forEach(sh => {
    if (sh.getLastColumn() < 1) return;
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(h => String(h).trim());
    RETIRED_COLS.forEach(name => {
      const i = head.indexOf(name);
      if (i < 0) return;
      const n = sh.getLastRow() < 2 ? 0 : sh.getRange(2, i + 1, sh.getLastRow() - 1).getValues().filter(r => String(r[0]).trim() !== '').length;
      filled += n;
      plan.push({ sh, col: i + 1, name });
    });
  });
  if (!plan.length) return ui.alert('Nothing to remove — the month tabs no longer have these columns.');
  const tabs = [...new Set(plan.map(p => p.sh.getName()))].join(', ');
  const ok = ui.alert('Remove old columns?',
    `This deletes ${[...new Set(plan.map(p => p.name))].join(', ')} from: ${tabs}.\n\n` +
    (filled ? `${filled} filled cell(s) in these columns will be deleted. Make a copy of the sheet first (File → Make a copy) if you may need them.` : 'These columns are empty.'),
    ui.ButtonSet.OK_CANCEL);
  if (ok !== ui.Button.OK) return;
  withLock_(() => plan.sort((a, b) => b.col - a.col).forEach(p => p.sh.deleteColumn(p.col)));   // right to left keeps positions valid
  clearCache();
  SpreadsheetApp.getActive().toast(`${plan.length} column(s) removed.`);
}

function societiesSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(SOCIETIES_TAB);
  if (sh) return sh;
  sh = ss.insertSheet(SOCIETIES_TAB);
  sh.getRange(1, 1, 1, SOCIETY_COLS.length).setValues([SOCIETY_COLS]).setFontWeight('bold').setBackground('#0c2a4c').setFontColor('#ffffff');
  const at = h => SOCIETY_COLS.indexOf(h);
  const seed = SOCIETY_SEED.map(([id, name, locality, builder, pincode, lat, lng]) => {
    const row = SOCIETY_COLS.map(() => '');
    Object.entries({ ID: id, Name: name, Locality: locality, Builder: builder, Pincode: pincode, Latitude: lat, Longitude: lng })
      .forEach(([h, v]) => { row[at(h)] = v; });
    return row;
  });
  sh.getRange(2, 1, seed.length, SOCIETY_COLS.length).setValues(seed);
  sh.getRange(1, at('Amenities') + 1).setNote('Comma separated, from: ' + AMENITIES.join(', '));
  sh.getRange(1, at('ID') + 1).setNote('Lowercase, no spaces, never change it once flats use it — e.g. soc-aparna-sarovar');
  sh.setFrozenRows(1);
  return sh;
}

function leadsSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(LEADS_TAB);
  if (sh) return sh;
  sh = ss.insertSheet(LEADS_TAB);
  sh.getRange(1, 1, 1, LEAD_COLS.length).setValues([LEAD_COLS]).setFontWeight('bold').setBackground('#0c2a4c').setFontColor('#ffffff');
  sh.getRange(2, LEAD_COLS.indexOf('Status') + 1, sh.getMaxRows() - 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['New', 'Contacted', 'Visit fixed', 'Closed'], true).build());
  sh.getRange(2, 1, sh.getMaxRows() - 1).setNumberFormat('dd-mmm-yyyy hh:mm');
  sh.getRange(2, LEAD_COLS.indexOf('Phone') + 1, sh.getMaxRows() - 1).setNumberFormat('@');   // keep +91 / leading 0
  sh.setFrozenRows(1);
  return sh;
}

/** Where each Societies-tab column is, by header name ({ Name: 0-based col, … }); missing columns are added at the right. */
function societyLayout_(sh) {
  sh = sh || societiesSheet_();
  const width = Math.max(1, sh.getLastColumn());
  const head = sh.getRange(1, 1, 1, width).getValues()[0].map(h => String(h).trim());
  const find = h => head.findIndex(x => norm_(x) === norm_(h));
  const missing = SOCIETY_COLS.filter(h => find(h) < 0);
  if (missing.length) {
    let next = head.length;
    while (next > 0 && !head[next - 1]) next--;
    fitColumns_(sh, next + missing.length);
    sh.getRange(1, next + 1, 1, missing.length).setValues([missing]).setFontWeight('bold').setBackground('#0c2a4c').setFontColor('#ffffff');
    missing.forEach((h, i) => { head[next + i] = h; });
    if (missing.includes('Map Link')) sh.getRange(1, find('Map Link') + 1).setNote('Paste the Google Maps link (Share → Copy link). Latitude / Longitude are filled in automatically.');
  }
  const idx = Object.fromEntries(SOCIETY_COLS.map(h => [h, find(h)]));
  return { idx, width: Math.max(head.length, ...Object.values(idx).map(i => i + 1)) };
}
const monthSheets_ = () => SpreadsheetApp.getActive().getSheets().filter(s => MONTH_TAB.test(s.getName()));

/** New tabs have only 26 columns (A–Z); the month tab may need more. */
function fitColumns_(sh, n) {
  const have = sh.getMaxColumns();
  if (have < n) sh.insertColumnsAfter(have, n - have);
  return sh;
}

function colLetter_(n) { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; }

/* ============================== form submit ============================== */

function onFormSubmit(e) {
  // Read the typed values (Dates, numbers) straight from the response row, keyed by question title.
  const src = e.range.getSheet();
  const headers = src.getRange(1, 1, 1, src.getLastColumn()).getValues()[0].map(String);
  withLock_(() => copyResponse_(headers, e.range.getValues()[0]));
}

/** Menu: copies form entries that never reached a month tab (e.g. the trigger was missing). Safe to run any time. */
function copyMissedEntries() {
  const ss = SpreadsheetApp.getActive();
  const src = responsesSheet_();
  if (!src) return SpreadsheetApp.getUi().alert('No form is sending responses to this spreadsheet.');
  const data = src.getDataRange().getValues();
  const headers = data[0].map(String);
  let n = 0;
  withLock_(() => {
    const seen = new Set(monthSheets_().flatMap(sh => readRows_(sh).map(r => entryKey_(r.submittedAt, r.submittedBy))));
    data.slice(1).forEach(values => {
      const { at, email } = meta_(headers, values);
      if (!at || seen.has(entryKey_(at, email))) return;
      copyResponse_(headers, values);
      n++;
    });
  });
  ss.toast(n ? `${n} entr${n === 1 ? 'y' : 'ies'} copied into the month tab.` : 'Nothing missing — every form entry is already in a month tab.');
}

/**
 * Menu: entries submitted after the form was changed but before this script was updated were copied with the
 * form columns blank. This re-reads those rows from the form responses and fills them in (code and status kept).
 */
function refillBlankEntries() {
  const ss = SpreadsheetApp.getActive();
  const src = responsesSheet_();
  if (!src) return SpreadsheetApp.getUi().alert('No form is sending responses to this spreadsheet.');
  const data = src.getDataRange().getValues();
  const headers = data[0].map(String);
  const byKey = new Map(data.slice(1).map(v => { const m = meta_(headers, v); return [entryKey_(m.at, m.email), v]; }));
  let n = 0;
  withLock_(() => monthSheets_().forEach(sh => {
    const L = layout_(sh);
    readRows_(sh, L).forEach(r => {
      if (r.society || r.rent || r.ownerPhone) return;   // has data — leave it alone
      const values = byKey.get(entryKey_(r.submittedAt, r.submittedBy));
      if (!values) return;
      const { fields, flags } = readResponse_(headers, values, r.submittedAt || new Date());
      Object.assign(r, fields);
      r.flags = [r.flags, ...flags].filter(Boolean).join(' · ');
      sh.getRange(r._row, 1, 1, L.width).setValues([fromRec_(L, r)]);
      n++;
    });
  }));
  clearCache();
  ss.toast(n ? `${n} blank entr${n === 1 ? 'y' : 'ies'} filled in from the form.` : 'No blank entries found.');
}

/** The responses tab of the current form (an old form's responses tab, if still linked, is skipped). */
function responsesSheet_() {
  const tabs = SpreadsheetApp.getActive().getSheets().filter(s => s.getFormUrl());
  const asksCurrent = s => s.getLastColumn() > 0 &&
    s.getRange(1, 1, 1, s.getLastColumn()).getValues()[0].some(h => norm_(h) === norm_(Q.towerFlat));
  return tabs.find(asksCurrent) || tabs[0];
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/** Submission time + submitter of a response row. */
function meta_(headers, values) {
  const ts = values[headers.indexOf('Timestamp')];
  return { at: ts instanceof Date ? ts : null, email: headers.map((h, i) => /^email/i.test(h) ? values[i] : '').find(Boolean) || '' };
}
const entryKey_ = (d, email) => (d instanceof Date ? Math.floor(d.getTime() / 1000) : String(d)) + '|' + String(email || '').toLowerCase();

/** One form response → a Pending row in its month's tab. */
function copyResponse_(headers, values) {
  const { at, email } = meta_(headers, values);
  const when = at || new Date();
  const sh = monthSheet_(when);
  const L = layout_(sh);
  // Next number after the highest in this month, so deleting a row never re-issues a code.
  const last = Math.max(0, ...readRows_(sh, L).map(r => Number(String(r.code).split('-')[2]) || 0));
  const code = 'FF-' + Utilities.formatDate(when, TZ, 'yyMM') + '-' + String(last + 1).padStart(3, '0');

  const { fields, flags } = readResponse_(headers, values, when);
  const rec = Object.assign({ code, status: STATUS.PENDING, submittedAt: when, submittedBy: email }, fields);
  const dup = findDuplicate_(rec);
  if (dup) flags.push('Possible duplicate of ' + dup);
  rec.flags = flags.join(' · ');

  sh.appendRow(fromRec_(L, rec));
  // keep phone / flat number as typed (no lost leading zeros, no "1802" turned into a number format)
  const r = sh.getLastRow();
  sh.getRange(r, L.idx.ownerPhone + 1).setNumberFormat('@').setValue(rec.ownerPhone);
  sh.getRange(r, L.idx.flatNo + 1).setNumberFormat('@').setValue(rec.flatNo);

  const where = rec.society === 'Other' ? rec.newSociety : rec.society;
  notify_(`New flat ${code}: ${rec.bhk || '?'} BHK in ${where}`,
    `Agent: ${rec.agentCode || '—'} — ₹${rec.rent}/month.\n${flags.join('\n')}\n\nOpen the sheet to approve: ${SpreadsheetApp.getActive().getUrl()}#gid=${sh.getSheetId()}`,
    email);
  return code;
}

/**
 * Form answers → month-tab values (by column key) + flags for the reviewer.
 * Works out the parts the form asks for in one answer: "Tower 3 – Flat 1802", "12th Floor (12/20)", "2.5 BHK"…
 */
function readResponse_(headers, values, when) {
  const keys = headers.map(norm_);
  // the same title can appear twice (old text question + the new dropdown) — use the one that has an answer
  const answer = title => {
    const k = norm_(title);
    const hits = keys.map((x, i) => x === k ? values[i] : undefined).filter(v => v !== undefined);
    return hits.find(v => v !== '' && v != null) ?? '';
  };
  const text = title => String(answer(title) == null ? '' : answer(title)).trim();
  const flags = [];
  const f = {};

  // society: match the Societies tab, else "Other" + the typed name (added to the Societies tab when approved)
  const picked = text(Q.society);
  const typed = !picked || norm_(picked) === norm_(OTHER_SOCIETY) ? text(Q.newSociety) : picked;
  const soc = matchSociety_(typed, readSocieties_());
  if (soc) f.society = soc.name;
  else {
    f.society = 'Other'; f.newSociety = typed;
    flags.push(`New society "${typed}" — it is added to the Societies tab when you approve`);
  }

  const tf = splitTowerFlat_(text(Q.towerFlat));
  f.tower = tf.tower || ''; f.flatNo = tf.flatNo || '';
  if (!tf.tower) flags.push('No tower in "' + text(Q.towerFlat) + '" — fill Tower if the society has more than one');

  const bhk = text(Q.bhk);
  const bhkNum = (/(\d+(?:\.5)?)/.exec(bhk) || [])[1];
  f.bhk = bhkNum ? Number(bhkNum) : '';
  if (!bhkNum) flags.push(`BHK "${bhk || 'blank'}" — fill BHK before approving`);

  f.rent = money_(answer(Q.rent));
  if (f.rent < 1000) flags.push(`Rent "${text(Q.rent)}" looks wrong — enter the full monthly amount (e.g. 45000)`);
  f.maintenance = money_(answer(Q.maintenance));
  f.area = money_(answer(Q.area)) || '';
  if (!f.area) flags.push('Area missing — fill it before approving');
  f.bathrooms = money_(answer(Q.bathrooms)) || '';
  f.balconies = text(Q.balconies) === '' ? '' : money_(answer(Q.balconies));

  const fl = parseFloor_(text(Q.floorLevel));
  f.floor = fl.floor === undefined ? '' : fl.floor;
  f.totalFloors = fl.totalFloors === undefined ? '' : fl.totalFloors;
  // "Other:" answers are typed by hand — accept "NE", "North East", "northeast"…
  const facing = text(Q.facing);
  f.facing = facingOf_(facing);
  if (facing && !FACINGS.includes(f.facing)) flags.push(`Facing "${facing}" not recognised — use East, West, North, South or North-East / North-West / South-East / South-West`);

  f.furnishing = pickWord_(text(Q.furnishing), {
    fullyfurnished: 'Furnished', furnished: 'Furnished', full: 'Furnished',
    semifurnished: 'Semi Furnished', semi: 'Semi Furnished', unfurnished: 'Unfurnished', bare: 'Unfurnished',
  });
  f.tenants = pickWord_(text(Q.tenants), {
    family: 'Family Only', familyonly: 'Family Only', bachelor: 'Bachelors Only', bachelors: 'Bachelors Only', bachelorsonly: 'Bachelors Only',
    both: 'Both Allowed', bothallowed: 'Both Allowed', any: 'Both Allowed',
  });
  const pets = text(Q.pets);
  f.pets = /case/i.test(pets) ? 'Case-by-case' : /^y/i.test(pets) ? 'Yes' : pets ? 'No' : '';

  f.availability = text(Q.availability);
  const from = answer(Q.availableFrom);
  f.availableFrom = AVAILABILITY[f.availability] === 'now' ? when : (from instanceof Date ? from : (from || when));
  if (AVAILABILITY[f.availability] === 'date' && !(from instanceof Date)) flags.push('"Available from Specific Date" but no date given');
  if (AVAILABILITY[f.availability] === 'occupied') flags.push('Occupied — stays off the website until Availability is changed');

  f.inventory = text(Q.inventory);
  f.description = text(Q.sideNote);
  f.video = text(Q.video);
  f.photos = text(Q.photos);
  if (photoIds_(f.photos).length < 3) flags.push('Fewer than 3 photos');
  f.ownerName = text(Q.ownerName);
  f.ownerPhone = text(Q.ownerPhone).replace(/[\s-]/g, '').replace(/^(\+?91)(?=[6-9]\d{9}$)/, '');
  if (!/^[6-9]\d{9}$/.test(f.ownerPhone)) flags.push(`Owner phone "${text(Q.ownerPhone)}" is not a 10-digit mobile`);
  f.agentCode = text(Q.agentCode).toUpperCase();
  if (f.society === 'Other' && /^https?:\/\//i.test(text(Q.newSocietyMap))) f.newSocietyMap = text(Q.newSocietyMap);
  return { fields: f, flags };
}

const norm_ = v => String(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const money_ = v => { if (typeof v === 'number') return v; const n = Number(String(v || '').replace(/rs\.?|inr|\/-|[₹,\s]/gi, '').replace(/k$/i, '000')); return isFinite(n) ? n : 0; };
const pickWord_ = (v, map) => map[String(v).toLowerCase().replace(/[^a-z]/g, '')] || String(v || '');
const FACING_SHORT = { e: 'East', w: 'West', n: 'North', s: 'South', ne: 'North-East', nw: 'North-West', se: 'South-East', sw: 'South-West',
  eastfacing: 'East', westfacing: 'West', northfacing: 'North', southfacing: 'South' };
/** "NE" / "North East" / "north-east facing" → "North-East"; anything else is returned as typed. */
const facingOf_ = v => { const k = norm_(v).replace(/facing$/, ''); return FACINGS.find(x => norm_(x) === k) || FACING_SHORT[k] || FACING_SHORT[k + 'facing'] || String(v || '').trim(); };

/** "Tower 3 – Flat 1802" → {tower:'3', flatNo:'1802'} · "T3-1802" · "B/1203" · "Flat 504, Block C" · "1203" (flat only). */
function splitTowerFlat_(v) {
  const s = String(v || '').trim();
  const flatAt = s.search(/\b(flat|door|unit)\b/i), towerAt = s.search(/\b(tower|block|wing)\b/i);
  const flatFirst = flatAt >= 0 && towerAt >= 0 && flatAt < towerAt;
  let t = s.replace(/\b(tower|towers|block|blk|wing|flat|flats|door|unit|apartment|apt|no|number|num)\b\.?/gi, ' ')
    .split(/[\s–—\-\/,|:#]+/).map(x => x.trim()).filter(Boolean);
  if (t.length === 1) { const m = /^([a-z])(\d{3,4})$/i.exec(t[0]); if (m) t = [m[1], m[2]]; }
  t = t.map(x => x.replace(/^t(\d+)$/i, '$1'));
  if (!t.length) return {};
  if (t.length === 1) return { flatNo: t[0] };
  const parts = flatFirst ? [t[t.length - 1], ...t.slice(0, -1)] : t;
  return { tower: parts[0].toUpperCase(), flatNo: parts.slice(1).join('-') };
}

/** "12th Floor (12/20)" → {floor:12, totalFloors:20} · "Ground" → 0 · "5 of 14". */
function parseFloor_(v) {
  const s = String(v || '').trim().toLowerCase();
  const pair = /(\d+|g)\s*(?:\/|of|out of)\s*(\d+)/.exec(s);
  if (pair) return { floor: pair[1] === 'g' ? 0 : +pair[1], totalFloors: +pair[2] };
  if (/\bground\b|^g$|^gf$|^g\s*floor/.test(s)) return { floor: 0 };
  const one = /(\d+)/.exec(s);
  return one ? { floor: +one[1] } : {};
}

/** Edit distance, for typos in a typed society name. */
function distance_(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const tmp = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = tmp; }
  }
  return d[b.length];
}

/**
 * Free-text "Aparna Zenon – Puppalaguda, Hyderabad" → the Societies-tab row. Accepts the id, name, "Name — Locality",
 * extra words (Apartments, Hyderabad…) and small typos. Two equally close societies → no guess.
 */
function matchSociety_(text, list) {
  const t = norm_(text);
  if (!t || t === 'other') return null;
  const exact = list.find(x => [x.label, x.name, x.id].some(v => norm_(v) === t));
  if (exact) return exact;
  const filler = /\b(the|apartments?|apts?|residency|residences|homes|enclave|gated|community|society|phase\s*\d*|hyderabad|telangana)\b/gi;
  const core = s => String(s).toLowerCase().replace(filler, ' ').replace(/[^a-z0-9]/g, '');
  const want = core(String(text).split(/\s[–—-]\s|[–—|,(]/)[0]) || core(text);
  if (!want) return null;
  const starts = list.filter(x => core(x.name) && t.startsWith(norm_(x.name))).sort((a, b) => b.name.length - a.name.length);
  if (starts.length) return starts[0];
  const scored = list.map(x => ({ x, d: distance_(want, core(x.name)) })).sort((a, b) => a.d - b.d);
  const best = scored[0];
  return best && best.d <= Math.max(1, Math.floor(want.length * 0.15)) && !(scored[1] && scored[1].d === best.d) ? best.x : null;
}

/** Same society + tower + flat number on another row that is still active → its code. */
function findDuplicate_(rec) {
  if (!rec.flatNo) return null;
  const unit = r => [r.society === 'Other' ? r.newSociety : r.society, r.tower, r.flatNo].map(norm_).join('|');
  const key = unit(rec);
  for (const sh of monthSheets_()) {
    for (const r of readRows_(sh)) {
      if ([STATUS.REJECTED, STATUS.RENTED].includes(r.status)) continue;
      if (unit(r) === key) return r.code;
    }
  }
  return null;
}

/* ============================== approvals (sheet edits) ============================== */

/** Installable on-edit trigger (runs as the sheet owner, so it may share Drive files). */
function onSheetEdit(e) {
  const sh = e.range.getSheet();
  const name = sh.getName();
  if (MONTH_TAB.test(name) || name === SOCIETIES_TAB) clearCache();
  if (name === SOCIETIES_TAB) {
    const SL = societyLayout_(sh);
    const touches = h => SL.idx[h] >= 0 && e.range.getColumn() <= SL.idx[h] + 1 && e.range.getLastColumn() >= SL.idx[h] + 1;
    // a society added / renamed appears in the form's dropdown right away
    if (touches('Name')) { try { refreshSocietyChoices(); } catch (err) { console.warn('Society dropdown not updated: ' + err); } }
    // a Google Maps link pasted / changed → Latitude & Longitude filled from it
    if (touches('Map Link')) {
      const rows = [];
      for (let r = Math.max(2, e.range.getRow()); r <= e.range.getLastRow(); r++) rows.push(r);
      fillSocietyLocations_(sh, SL, rows, true);
    }
    return;
  }
  if (!MONTH_TAB.test(name)) return;
  const L = layout_(sh);
  const col = L.idx.status + 1;
  if (e.range.getColumn() > col || e.range.getLastColumn() < col) return;

  const by = (e.user && e.user.getEmail && e.user.getEmail()) || '';
  for (let r = Math.max(2, e.range.getRow()); r <= e.range.getLastRow(); r++) applyStatus_(sh, L, r, by);
}

function applyStatus_(sh, L, rowNo, by) {
  const r = readRow_(sh, L, rowNo);
  const set = (key, v) => setCell_(sh, L, rowNo, key, v);

  if (r.status === STATUS.APPROVED) {
    // Approval is never blocked. The script only helps: it adds a new society to the Societies tab, and notes in
    // Flags anything that keeps the flat off the website until someone fills it in.
    const notes = [];
    let soc = matchSociety_(r.society, readSocieties_()) || matchSociety_(r.newSociety, readSocieties_());
    if (!soc && (r.newSociety || (r.society && r.society !== 'Other'))) soc = addSociety_(r.newSociety || r.society, r.newSocietyMap);
    if (soc && soc.name !== r.society) { set('society', soc.name); r.society = soc.name; }
    if (soc && String(soc.g('Map Link') || '').trim() && (!num_(soc.g('Latitude')) || !num_(soc.g('Longitude')))) {
      const ssh = societiesSheet_(), SL = societyLayout_(ssh);
      const at = readSocieties_().findIndex(x => x.id === soc.id);
      if (at >= 0) fillSocietyLocations_(ssh, SL, [findSocietyRow_(ssh, SL, soc.id)], true);
      soc = readSocieties_().find(x => x.id === soc.id) || soc;
    }
    if (!soc) notes.push('Society is blank — fill the Society cell');
    else if (!num_(soc.g('Latitude')) || !num_(soc.g('Longitude'))) notes.push(`Paste the Google Maps link for "${soc.name}" in the Societies tab (Map Link) — the flat shows on the website after that`);
    const blanks = [!num_(r.bhk) && 'BHK', num_(r.rent) < 1000 && 'Rent (full ₹ amount)', num_(r.area) < 200 && 'Area (sq.ft)'].filter(Boolean);
    if (blanks.length) notes.push('Website shows it once these are filled: ' + blanks.join(', '));
    set('flags', notes.join(' · '));
    if (!r.approvedAt) { set('approvedAt', new Date()); set('approvedBy', by); }
    set('lastConfirmed', new Date());
    setSharing_(r, DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } else if (r.status === STATUS.REJECTED) {
    setSharing_(r, DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  }
}

function setSharing_(r, access, permission) {
  [...photoIds_(r.photos), ...photoIds_(r.floorPlan)].forEach(id => {
    try { DriveApp.getFileById(id).setSharing(access, permission); } catch (err) { console.warn('Sharing failed for ' + id + ': ' + err); }
  });
}

/** Menu: stamps "Last Confirmed" = now on the selected rows (after calling the owner). */
function confirmSelected() {
  const sh = SpreadsheetApp.getActiveSheet();
  if (!MONTH_TAB.test(sh.getName())) return SpreadsheetApp.getUi().alert('Select rows in a month tab (e.g. 2026-11) first.');
  const L = layout_(sh);
  const sel = sh.getActiveRange();
  let n = 0;
  for (let r = Math.max(2, sel.getRow()); r <= sel.getLastRow(); r++) {
    if (sh.getRange(r, L.idx.status + 1).getValue() !== STATUS.APPROVED) continue;
    setCell_(sh, L, r, 'lastConfirmed', new Date()); n++;
  }
  clearCache();
  SpreadsheetApp.getActive().toast(n + ' listing(s) confirmed today.');
}

/** Daily 9 am: emails the approved listings that need a call to the owner. */
function morningReminder() {
  const limit = Date.now() - CONFIG.freshDays * 86400000;
  const stale = [];
  monthSheets_().forEach(sh => readRows_(sh).forEach(r => {
    if (r.status !== STATUS.APPROVED) return;
    if (!(r.lastConfirmed instanceof Date) || r.lastConfirmed.getTime() < limit) stale.push(`${r.code} — ${r.bhk} BHK, ${r.society} — owner ${r.ownerName} ${r.ownerPhone}`);
  }));
  if (stale.length) notify_(`${stale.length} listing(s) to re-confirm today`,
    'Call the owner, then select the row and use FindFlat → "Mark selected rows as confirmed today" (or set Status to Rented).\n\n' + stale.join('\n'));
}

/* ============================== website API ============================== */

/**
 * GET              → { updatedAt, flats, societies } with public fields only (the website reads this).
 * GET ?page=submit → the listing form for agents, with a searchable society box (Form.html).
 */
function doGet(e) {
  if (e && e.parameter && e.parameter.page === FORM_PAGE) return listingFormPage_();
  const cache = CacheService.getScriptCache();
  let json = cache.get(CACHE_KEY);
  if (!json) {
    json = JSON.stringify(buildListings_());
    try { cache.put(CACHE_KEY, json, 300); } catch (err) { /* over 100 KB — serve uncached */ }
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

function clearCache() { CacheService.getScriptCache().remove(CACHE_KEY); }

function buildListings_() {
  const societies = readSocieties_();
  const flats = [];
  monthSheets_().forEach(sh => readRows_(sh).forEach(r => {
    const availability = PUBLIC_STATUS[r.status];
    if (!availability || AVAILABILITY[String(r.availability || '').trim()] === 'occupied') return;   // occupied: not on the website
    const societyId = societyIdFor_(r.society, societies);
    if (societyId) flats.push(toFlat_(r, societyId, availability));
  }));
  return { updatedAt: new Date().toISOString(), flats, societies: societies.map(s => toSociety_(s, flats)) };
}

const num_ = v => { const n = Number(String(v).replace(/[^0-9.]/g, '')); return isFinite(n) ? n : 0; };
const iso_ = v => v instanceof Date ? v.toISOString() : null;
const day_ = v => v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v || '');
const img_ = id => `https://lh3.googleusercontent.com/d/${id}=w1600`;

/** Drive file ids from a file-upload answer ("https://drive.google.com/open?id=…, …"). */
function photoIds_(cell) { return String(cell || '').match(/[-\w]{25,}/g) || []; }

/** Public projection of a month-tab row — `priv` columns (owner, tower, flat no, agent, notes…) never leave the sheet. */
function toFlat_(r, societyId, availability) {
  const code = String(r.code);
  const bhk = num_(r.bhk);
  const floorPlan = photoIds_(r.floorPlan)[0];
  const pets = String(r.pets || '');
  return {
    id: code.toLowerCase(), code, societyId, bhk,
    title: `${bhk} BHK Apartment`,
    rent: num_(r.rent), maintenance: num_(r.maintenance), deposit: 0, depositMonths: 0,   // deposit is not collected — the site says "Ask us"
    areaSqft: num_(r.area), bathrooms: num_(r.bathrooms), balconies: num_(r.balconies),
    furnishing: r.furnishing, facing: FACINGS.includes(r.facing) ? r.facing : '',
    floor: num_(r.floor), totalFloors: num_(r.totalFloors),
    availableFrom: day_(r.availableFrom), tenantType: r.tenants, propertyAge: '', parking: '',
    petsAllowed: pets === 'Yes', petsCaseByCase: /case/i.test(pets) || undefined, verified: false,
    availability, lastVerifiedAt: iso_(r.lastConfirmed),
    postedOn: day_(r.approvedAt || r.submittedAt),
    description: String(r.description || ''),
    furnishingItems: String(r.inventory || '') || undefined,
    availabilityType: AVAILABILITY[String(r.availability || '').trim()],
    images: photoIds_(r.photos).map(img_),
    floorPlan: floorPlan ? img_(floorPlan) : undefined,
    videoUrl: r.video || undefined,
  };
}

function readSocieties_() {
  const sh = societiesSheet_();
  if (sh.getLastRow() < 2) return [];
  const L = societyLayout_(sh);
  return sh.getRange(2, 1, sh.getLastRow() - 1, L.width).getValues()
    .map(r => ({ r, g: h => (L.idx[h] >= 0 ? r[L.idx[h]] : '') }))
    .filter(({ g }) => String(g('ID')).trim() && String(g('Name')).trim())
    .map(({ r, g }) => {
      return {
        id: String(g('ID')).trim(), name: String(g('Name')).trim(), locality: String(g('Locality')).trim(),
        label: `${String(g('Name')).trim()} — ${String(g('Locality')).trim()}`, row: r, g,
      };
    });
}

/**
 * Adds a society typed in the form ("Aparna zenon – Puppalaguda, Hyderabad") to the Societies tab:
 * ID soc-aparna-zenon, Name "Aparna Zenon", Locality "Puppalaguda". With a Google Maps link, Latitude / Longitude are
 * filled from it; otherwise staff paste the link later.
 */
function addSociety_(typed, mapLink) {
  const text = String(typed || '').trim();
  if (!text || norm_(text) === 'other') return null;
  const parts = text.split(/\s[–—-]\s|[–—|(]/);
  const name = parts[0].split(',')[0].trim().replace(/\s+/g, ' ').replace(/\b[a-z]/g, c => c.toUpperCase());
  const locality = (parts[1] || text.split(',')[1] || '').split(',')[0].replace(/[)]/g, '').trim()
    .replace(/^hyderabad$/i, '').replace(/\b[a-z]/g, c => c.toUpperCase());
  const list = readSocieties_();
  const base = 'soc-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  let id = base;
  for (let n = 2; list.some(x => x.id === id); n++) id = base + '-' + n;
  const sh = societiesSheet_();
  const L = societyLayout_(sh);
  const row = Array(L.width).fill('');
  row[L.idx.ID] = id; row[L.idx.Name] = name; row[L.idx.Locality] = locality;
  const link = /^https?:\/\//i.test(String(mapLink || '').trim()) ? String(mapLink).trim() : '';
  if (link) {
    row[L.idx['Map Link']] = link;
    const c = coordsFromMapLink_(link);
    if (c) { row[L.idx.Latitude] = c.lat; row[L.idx.Longitude] = c.lng; }
  }
  sh.appendRow(row);
  try { refreshSocietyChoices(); } catch (err) { console.warn('Society dropdown not updated: ' + err); }
  return readSocieties_().find(x => x.id === id) || null;
}

/* ---------- Google Maps link → latitude / longitude ---------- */

/**
 * Coordinates from a Google Maps link. Handles full links (…/place/Name/@17.4,78.3,17z/data=…!3d17.44!4d78.34),
 * ?q=17.44,78.34 links and short share links (maps.app.goo.gl/…, followed to the full link). A link that only names
 * the place (…?q=Aparna+Zenon) is looked up with Google's geocoder (marked approx).
 */
function coordsFromMapLink_(link) {
  let url = String(link || '').trim();
  coordsFromMapLink_.error = '';
  if (!/^https?:\/\//i.test(url)) { coordsFromMapLink_.error = 'not a link'; return null; }
  for (let hop = 0; hop < 5; hop++) {
    const c = coordsInUrl_(url);
    if (c) return c;
    let res;
    try { res = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true }); }
    catch (err) {
      // usually: the "Connect to an external service" permission was not granted yet → run setup and allow it
      coordsFromMapLink_.error = String(err && err.message || err);
      break;
    }
    const h = res.getHeaders();
    const next = h.Location || h.location;
    if (!next) {
      // no redirect — the page itself usually still contains the pin (…!3d17.39…!4d78.35… or @17.39,78.35)
      const body = res.getContentText().slice(0, 300000);
      const inPage = coordsInUrl_((/https:\/\/www\.google\.[a-z.]+\/maps\/[^"'\s<>]+/.exec(body) || [''])[0]) || coordsInUrl_(body);
      if (inPage) return inPage;
      break;
    }
    url = next;
  }
  const place = placeQuery_(url);
  if (place) {
    try {
      const g = Maps.newGeocoder().setRegion('in').geocode(place);
      const hit = g && g.results && g.results[0];
      if (hit) return { lat: hit.geometry.location.lat, lng: hit.geometry.location.lng, approx: true };
    } catch (err) { /* geocoder quota / no result */ }
  }
  return null;
}

function decode_(u) { try { return decodeURIComponent(String(u)); } catch (e) { return String(u); } }

function coordsInUrl_(u) {
  const s = decode_(u);
  const m = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(s)                                          // the pinned place itself
    || /[?&](?:q|query|ll|destination|center|daddr)=(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/.exec(s)    // ?q=17.44,78.34
    || /\/maps\/(?:place|search|dir)\/\+?(-?\d{1,2}\.\d{3,})\s*,\s*\+?(-?\d{1,3}\.\d{3,})/.exec(s)
    || /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(s);                                                // map view centre
  if (!m) {
    // dropped pin written as degrees/minutes/seconds: 17°23'25.2"N 78°21'41.2"E
    const d = /(\d{1,2})°\s*(\d{1,2})'\s*([\d.]+)"\s*([NS])[\s+,]*(\d{1,3})°\s*(\d{1,2})'\s*([\d.]+)"\s*([EW])/i.exec(s.replace(/\+/g, ' '));
    if (!d) return null;
    const dec = (deg, min, sec, hemi) => (+deg + +min / 60 + +sec / 3600) * (/[SW]/i.test(hemi) ? -1 : 1);
    return { lat: +dec(d[1], d[2], d[3], d[4]).toFixed(6), lng: +dec(d[5], d[6], d[7], d[8]).toFixed(6) };
  }
  const lat = +m[1], lng = +m[2];
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng) ? { lat, lng } : null;
}

/** "…/maps/place/Aparna+Zenon/…" or "…?q=Aparna+Zenon" → "Aparna Zenon". */
function placeQuery_(u) {
  const s = decode_(String(u).replace(/\+/g, ' '));
  const m = /[?&](?:q|query)=([^&]+)/.exec(s) || /\/maps\/place\/([^/@?]+)/.exec(s);
  return m ? m[1].trim() : '';
}

/** Fills Latitude / Longitude from Map Link for the given Societies-tab rows (force = also overwrite existing ones). */
function fillSocietyLocations_(sh, L, rows, force) {
  let filled = 0, failed = 0;
  rows.forEach(r => {
    const linkCell = sh.getRange(r, L.idx['Map Link'] + 1);
    const link = String(linkCell.getValue() || '').trim();
    if (!link) return;
    const latCell = sh.getRange(r, L.idx.Latitude + 1), lngCell = sh.getRange(r, L.idx.Longitude + 1);
    if (!force && num_(latCell.getValue()) && num_(lngCell.getValue())) return;
    const c = coordsFromMapLink_(link);
    if (c) {
      latCell.setValue(c.lat); lngCell.setValue(c.lng);
      linkCell.setNote(c.approx ? 'Location found from the place name — open the link and check the pin is right.' : '');
      clearMapFlags_(String(sh.getRange(r, L.idx.Name + 1).getValue()).trim());
      filled++;
    } else {
      const why = coordsFromMapLink_.error;
      linkCell.setNote(/authoriz|permission/i.test(why)
        ? 'Not read yet: the script needs the "Connect to an external service" permission. In Apps Script run setup and click Allow, then use FindFlat → Fill map locations.'
        : 'Could not read a location from this link' + (why ? ` (${why.slice(0, 120)})` : '') + '. In Google Maps open the place → Share → Copy link, and paste it here — or type Latitude / Longitude.');
      failed++;
    }
  });
  if (filled) clearCache();
  return { filled, failed };
}

/** Row number (2…) of a society in the Societies tab, by ID. */
function findSocietyRow_(sh, L, id) {
  const ids = sh.getRange(2, L.idx.ID + 1, Math.max(1, sh.getLastRow() - 1)).getValues().map(r => String(r[0]).trim());
  return ids.indexOf(id) + 2;
}

/** Once a society has a location, the "Paste the Google Maps link for …" note on its flats is out of date — remove it. */
function clearMapFlags_(societyName) {
  if (!societyName) return;
  const stale = `Paste the Google Maps link for "${societyName}"`;
  monthSheets_().forEach(sh => {
    const L = layout_(sh);
    readRows_(sh, L).forEach(r => {
      const flags = String(r.flags || '');
      if (!flags.includes(stale)) return;
      setCell_(sh, L, r._row, 'flags', flags.split(' · ').filter(x => !x.startsWith(stale)).join(' · '));
    });
  });
}

/** Menu: fills Latitude / Longitude for every society that has a Map Link but no location yet. */
function fillSocietyLocations() {
  const sh = societiesSheet_();
  const L = societyLayout_(sh);
  const rows = [];
  for (let r = 2; r <= sh.getLastRow(); r++) rows.push(r);
  const { filled, failed } = fillSocietyLocations_(sh, L, rows, false);
  SpreadsheetApp.getActive().toast(`${filled} location(s) filled from map links` + (failed ? `, ${failed} link(s) could not be read (see the note on the cell)` : '') + '.', 'FindFlat', 8);
}

/** Society cell text → society id. Accepts the plain name, "Name — Locality", the id, or a near spelling. */
function societyIdFor_(text, list) {
  const s = matchSociety_(text, list || readSocieties_());
  return s ? s.id : null;
}

function toSociety_(s, flats) {
  const g = s.g;
  const amenities = String(g('Amenities') || '').split(',').map(a => a.trim()).filter(a => AMENITIES.includes(a));
  const images = photoIds_(g('Photos')).map(img_);
  return {
    id: s.id, name: s.name, builder: String(g('Builder') || ''), locality: s.locality, city: 'Hyderabad',
    mapUrl: /^https:\/\/(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(String(g('Map Link') || '').trim())
      ? String(g('Map Link')).trim() : undefined,
    pincode: String(g('Pincode') || ''), lat: num_(g('Latitude')), lng: num_(g('Longitude')),
    rating: 0, reviewsCount: 0, totalAcres: num_(g('Acres')), towers: num_(g('Towers')), totalUnits: num_(g('Units')),
    completedYear: num_(g('Year')),
    bhkTypes: [...new Set(flats.filter(f => f.societyId === s.id).map(f => f.bhk))].sort((a, b) => a - b),
    highlights: amenities.slice(0, 4), amenities,
    about: String(g('About') || ''), coverImage: images[0] || '', images, nearby: [], reviews: [],
  };
}

/** POST (text/plain JSON) from the website: { kind: 'enquiry' | 'report' | 'alert', ...fields }. */
function doPost(e) {
  const d = JSON.parse(e.postData.contents);
  const lead = {
    enquiry: () => [d.type || 'enquiry', d.name, d.phone, `${d.listingId} — ${d.listingTitle}`,
      [d.message, d.preferredDate && `Visit: ${d.preferredDate} ${d.preferredSlot || ''}`, d.email].filter(Boolean).join('\n')],
    report: () => ['report: ' + d.reason, '', d.phone || '', d.propertyCode, d.details || ''],
    alert: () => ['alert', d.name, d.phone, d.societyId || d.locality || '',
      [d.bhk && d.bhk + ' BHK', d.maxBudget && 'up to ₹' + d.maxBudget].filter(Boolean).join(', ')],
  }[d.kind];
  if (!lead) return json_({ ok: false, duplicate: false, reference: '' });

  const [kind, name, phone, listing, details] = lead().map(v => String(v || '').slice(0, 2000));
  const sh = leadsSheet_();
  sh.appendRow([new Date(), kind, name, phone, listing, details, 'New']);
  const reference = 'LD-' + String(sh.getLastRow() - 1).padStart(4, '0');
  notify_(`Website ${kind}: ${name || phone || listing}`, `${name} ${phone}\n${listing}\n${details}\n\n${SpreadsheetApp.getActive().getUrl()}`);
  return json_({ ok: true, duplicate: false, reference });
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ============================== listing form (web page) ============================== */

/**
 * The same questions as the Google Form, as a web page with a type-to-search society box: <web-app URL>?page=submit
 * A submission goes through copyResponse_() exactly like a Google Form entry — same month tab, FF- code, flags,
 * approval and website feed. Photos are saved to a private Drive folder and shared only when the flat is approved.
 */
const FORM_PAGE = 'submit';
const PHOTO_FOLDER = 'BHP – Flat Photos (listing form)';
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

function listingFormPage_() {
  const t = HtmlService.createTemplateFromFile('Form');
  // societies for the search box — "<" escaped so a name can never close the <script> tag
  t.societiesJson = JSON.stringify(societyChoices_().filter(n => n !== OTHER_SOCIETY)).replace(/</g, '\\u003c');
  return t.evaluate()
    .setTitle('BHP – Rental Flat Listing Submission')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function photoFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('PHOTO_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* deleted — make a new one */ } }
  const folder = DriveApp.createFolder(PHOTO_FOLDER);
  props.setProperty('PHOTO_FOLDER_ID', folder.getId());
  return folder;
}

/** Called by Form.html for each photo (already shrunk in the browser): { name, type, data: base64 } → Drive file id. */
function uploadListingPhoto(file) {
  if (!file || !/^image\/(jpeg|png|webp|heic|heif|gif)$/i.test(String(file.type))) throw new Error('Only photos (JPG / PNG) can be uploaded.');
  const bytes = Utilities.base64Decode(String(file.data || ''));
  if (!bytes.length) throw new Error('The photo was empty — please choose it again.');
  if (bytes.length > MAX_PHOTO_BYTES) throw new Error('A photo is larger than 10 MB.');
  const name = String(file.name || 'photo').replace(/[^\w.\- ]+/g, '_').slice(0, 80);
  return photoFolder_().createFile(Utilities.newBlob(bytes, file.type, name)).getId();
}

/** Called by Form.html on submit. Returns { ok, code } or throws a message the page shows to the agent. */
function submitListing(d) {
  d = d || {};
  if (d.website) return { ok: true, code: '' };   // honeypot field — filled only by spam bots
  const s = (k, max) => String(d[k] == null ? '' : d[k]).trim().slice(0, max || 200);
  const missing = [['agentCode', 'Agent Code'], ['society', 'Gated Community'], ['ownerPhone', 'Owner Contact Number'], ['rent', 'Monthly Rent']]
    .filter(([k]) => !s(k)).map(([, label]) => label);
  if (missing.length) throw new Error('Please fill: ' + missing.join(', '));

  const typedSociety = s('society', 150);
  const known = societyChoices_().some(n => norm_(n) === norm_(typedSociety));
  const photoIds = (Array.isArray(d.photoIds) ? d.photoIds : []).map(String).filter(id => /^[-\w]{25,}$/.test(id)).slice(0, 30);
  const day = s('availableFrom', 10);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), 12) : '';

  // the answers under the Google Form's own question titles, so readResponse_() treats both the same way
  const answers = {
    'Email Address': 'Website form',                 // shows as "Submitted By"
    [Q.agentCode]: s('agentCode', 40),
    [Q.photos]: photoIds.map(id => 'https://drive.google.com/open?id=' + id).join(', '),
    [Q.society]: known ? typedSociety : OTHER_SOCIETY,
    [Q.newSociety]: known ? '' : typedSociety,
    [Q.newSocietyMap]: known ? '' : s('societyMap', 500),
    [Q.towerFlat]: s('towerFlat', 60),
    [Q.ownerName]: s('ownerName', 80),
    [Q.ownerPhone]: s('ownerPhone', 20),
    [Q.bhk]: s('bhk', 20),
    [Q.facing]: s('facing', 20),
    [Q.area]: s('area', 20),
    [Q.floorLevel]: s('floorLevel', 40),
    [Q.bathrooms]: s('bathrooms', 5),
    [Q.balconies]: s('balconies', 5),
    [Q.furnishing]: s('furnishing', 30),
    [Q.inventory]: s('inventory', 1500),
    [Q.rent]: s('rent', 20),
    [Q.maintenance]: s('maintenance', 20),
    [Q.availability]: s('availability', 40),
    [Q.availableFrom]: from,
    [Q.tenants]: s('tenants', 30),
    [Q.pets]: s('pets', 20),
    [Q.sideNote]: s('sideNote', 2000),
    [Q.video]: s('video', 300),
  };
  const headers = ['Timestamp', ...Object.keys(answers)];
  const values = [new Date(), ...Object.values(answers)];
  let code = '';
  withLock_(() => { code = copyResponse_(headers, values); });
  return { ok: true, code };
}

function notify_(subject, body, except) {
  const to = CONFIG.notifyEmails.split(',').map(s => s.trim()).filter(s => s && s !== except);
  if (to.length) MailApp.sendEmail(to.join(','), '[FindFlat] ' + subject, body);
}
