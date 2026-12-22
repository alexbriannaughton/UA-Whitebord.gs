const TECH_FAMILY_METADATA_KEY = 'ua_tech_family_v1';
const TECH_FAMILY_PREVIEW_SCRIPT_ID = '13qf5G9dGt1JuGQ5CF746B_Mr4_pTLDAq48DztmcSid52xVgKNwotZEo8';

function addTechAppt(appointment, uaLocSheetName, previewAnimalInfo) {
  if (previewAnimalInfo && ScriptApp.getScriptId() !== TECH_FAMILY_PREVIEW_SCRIPT_ID) {
    throw new Error('Synthetic tech patients are available only in the development whiteboard');
  }
  const coords = techFamilyCoords(uaLocSheetName);
  if (!coords) return;
  const contactId = techFamilyId(appointment.contact_id);
  const consultId = techFamilyId(appointment.consult_id);
  techFamilyId(appointment.animal_id);
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(uaLocSheetName);
  const range = sheet.getRange(coords);

  // Phase 1: Ignore verified replays before fetching a name. Owner and visit
  // IDs identify the group; patient names never trigger family comparisons.
  const initial = readTechFamilies(sheet, range);
  const replay = initial.find(row => row.state && row.state.ids.includes(consultId));
  if (replay && !replay.pending) {
    if (replay.state.contactId !== contactId) throw new Error('Tech visit owner changed; review the current entry');
    return { outcome: 'duplicate', location: uaLocSheetName, row: replay.row };
  }

  // Phase 2: Fetch only this incoming pet, outside the write lock. No provider
  // request or rate-limit sleep may block another tech-column sheet update.
  const animalInfo = previewAnimalInfo || getAnimalInfo(appointment.animal_id);
  if (typeof animalInfo[0] !== 'string' || !animalInfo[0].trim()) throw new Error('Tech patient name unavailable');
  const text = `${animalInfo[0]} (${animalInfo[1] || UNKNOWN_SPECIES_STRING}) - ${appointment.description || ''}`;

  // Phase 3: Re-read after acquiring the lock, so simultaneous arrivals for
  // one family append to the same current entry rather than losing a pet.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error('Tech column busy; retry the update');
  try {
    const rows = readTechFamilies(sheet, range);
    if (rows.some(row => row.blockedContact === contactId)) throw new Error('Tech family update needs review');
    const existing = rows.find(row => row.state && row.state.ids.includes(consultId));
    if (existing) {
      if (existing.state.contactId !== contactId) throw new Error('Tech visit owner changed; review the current entry');
      if (existing.pending) {
        if (existing.pendingColor) {
          sheet.getRange(existing.row, range.getColumn(), 1, range.getNumColumns()).setBackground(existing.pendingColor);
          SpreadsheetApp.flush();
        }
        saveTechFamily(sheet, existing, existing.state);
      }
      return { outcome: 'duplicate', location: uaLocSheetName, row: existing.row };
    }
    const legacy = rows.find(row => row.link && row.link.type === 'Consult' && row.link.id === consultId);
    const family = rows.find(row => row.state && row.state.contactId === contactId);
    const target = legacy || family || rows.find(row => row.empty);
    if (!target) return { outcome: 'full', location: uaLocSheetName };

    // Phase 4: Keep the first arrival time and existing staff text. Legacy
    // single-pet entries acquire their known owner ID when their own webhook
    // next arrives; unrelated legacy entries are never guessed or fetched.
    const previousIds = target.state ? target.state.ids : legacy ? [consultId] : [];
    const ids = previousIds.includes(consultId) ? previousIds : [...previousIds, consultId];
    const newText = target.empty ? text : legacy ? target.text : `${target.text}\n${text}`;
    const url = `${SITE_PREFIX}/?recordclass=Contact&recordid=${contactId}`;
    const incomingColor = techFamilyColor(appointment.type_id);
    const color = target.empty ? incomingColor
      : target.color === 'orange' || target.color === '#ffa500' || incomingColor === 'orange' ? 'orange'
        : target.color === incomingColor ? target.color : STANDARD_GREY;
    const state = { version: 1, contactId, ids };

    // Store a recoverable intent before changing cells. On a service failure,
    // the next event can distinguish the old display from the committed one
    // without storing patient names/descriptions in hidden metadata.
    const pending = { ...state, pending: {
      beforeIds: previousIds,
      before: techFamilyDigest(target.text, target.url),
      after: techFamilyDigest(newText, url),
      color,
    } };
    saveTechFamily(sheet, target, pending);
    const rowRange = sheet.getRange(target.row, range.getColumn(), 1, range.getNumColumns());
    if (target.empty) {
      const time = convertEpochToUserTimezone(appointment.modified_at);
      rowRange.offset(0, 0, 1, 2).setRichTextValues([[simpleTextToRichText(time), makeLink(newText, url)]]);
    } else rowRange.offset(0, 1, 1, 1).setRichTextValues([[makeLink(newText, url)]]);
    rowRange.offset(0, 1, 1, 1).setWrap(true);
    rowRange.setBackground(color);
    SpreadsheetApp.flush();
    saveTechFamily(sheet, target, state);
    const result = { outcome: legacy ? 'adopted' : target.empty ? 'created' : 'appended',
      location: uaLocSheetName, row: target.row, patients: ids.length };
    console.log(JSON.stringify({ event: 'tech_family_written', ...result }));
    return result;
  } finally {
    try { SpreadsheetApp.flush(); }
    finally { lock.releaseLock(); }
  }
}

function techFamilyCoords(location) {
  return { CH: 'K6:O21', WC: 'K4:N11' }[location];
}

function techFamilyId(value) {
  const id = String(value);
  if (!/^[1-9]\d*$/.test(id)) throw new Error('Tech appointment identity unavailable');
  return id;
}

function techFamilyLink(richText) {
  if (!richText) return null;
  const urls = [richText.getLinkUrl(), ...richText.getRuns().map(run => run.getLinkUrl())];
  for (const url of urls) {
    const match = url && url.startsWith(`${SITE_PREFIX}/?`)
      && url.match(/[?&]recordclass=(Consult|Contact)&recordid=([1-9]\d*)(?:&|$)/);
    if (match) return { type: match[1], id: match[2], url };
  }
  return null;
}

function readTechFamilies(sheet, range) {
  const metadata = new Map();
  for (const item of sheet.createDeveloperMetadataFinder().withKey(TECH_FAMILY_METADATA_KEY).find()) {
    const row = item.getLocation().getRow();
    if (!row) continue;
    const index = row.getRow();
    if (!metadata.has(index)) metadata.set(index, []);
    metadata.get(index).push(item);
  }
  const values = range.getValues();
  const rich = range.getRichTextValues();
  const colors = range.offset(0, 0, range.getNumRows(), 1).getBackgrounds();
  return values.map((cells, i) => {
    const row = range.getRow() + i;
    const text = String(cells[1] || '');
    const link = techFamilyLink(rich[i][1]);
    const items = metadata.get(row) || [];
    const result = { row, values: cells, text, link, url: link ? link.url : '',
      color: colors[i][0], metadata: items, empty: cells.slice(1).every(cellIsEmpty) };
    if (!text || items.length !== 1) return result;
    let state;
    try { state = JSON.parse(items[0].getValue()); } catch (_) { return result; }
    if (state.version !== 1 || !/^[1-9]\d*$/.test(state.contactId)
      || !Array.isArray(state.ids) || !state.ids.length
      || state.ids.some(id => typeof id !== 'string' || !/^[1-9]\d*$/.test(id))) return result;
    let ids = state.ids;
    if (state.pending) {
      const hash = techFamilyDigest(text, result.url);
      if (hash === state.pending.after) {
        ids = state.ids;
        result.pendingColor = state.pending.color;
      }
      else if (hash === state.pending.before && Array.isArray(state.pending.beforeIds)) ids = state.pending.beforeIds;
      else return { ...result, blockedContact: state.contactId };
      result.pending = true;
    }
    const sameOwner = link && link.type === 'Contact' && link.id === state.contactId;
    const sameVisit = link && link.type === 'Consult' && ids.length === 1 && link.id === ids[0];
    if (!sameOwner && !sameVisit) return result;
    result.state = { version: 1, contactId: state.contactId, ids };
    return result;
  });
}

function saveTechFamily(sheet, row, state) {
  const value = JSON.stringify(state);
  if (value.length > 1000) throw new Error('Tech family entry is too large');
  if (row.metadata.length === 1) row.metadata[0].setValue(value);
  else {
    for (const item of row.metadata) item.remove();
    // Metadata requires an unbounded whole row, even if a bounded range
    // happens to span every current column on the sheet.
    sheet.getRange(`${row.row}:${row.row}`).addDeveloperMetadata(
      TECH_FAMILY_METADATA_KEY, value, SpreadsheetApp.DeveloperMetadataVisibility.PROJECT);
    row.metadata = sheet.createDeveloperMetadataFinder().withKey(TECH_FAMILY_METADATA_KEY).find()
      .filter(item => item.getLocation().getRow()?.getRow() === row.row);
  }
}

function techFamilyDigest(text, url) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify([text, url]))
    .map(byte => (byte & 255).toString(16).padStart(2, '0')).join('');
}

function techFamilyColor(typeId) {
  if (Number(typeId) === EZYVET_AGE_TNT_APPT_TYPE_ID) return 'orange';
  // Match Sheets' getBackgrounds() output before comparing family colors.
  const color = TYPE_ID_TO_CATEGORY.get(Number(typeId))?.color || STANDARD_GREY;
  return color === 'yellow' ? '#ffff00' : color.toLowerCase();
}

// Run in the DEV editor to exercise real sheet writes with synthetic pets.
// This guard prevents the preview from writing into the production project.
function previewTechFamilyOnDev() {
  if (ScriptApp.getScriptId() !== TECH_FAMILY_PREVIEW_SCRIPT_ID) {
    throw new Error('Tech family preview is available only in the development whiteboard');
  }
  const results = [];
  for (const location of [CH_SHEET_NAME, WC_SHEET_NAME]) {
    const base = location === CH_SHEET_NAME ? 999991000 : 999992000;
    const common = { contact_id: base, active: true, type_id: EZYVET_SCHEDULED_TECH_APPT_TYPE_ID,
      modified_at: Math.floor(Date.now() / 1000) };
    const first = { ...common, consult_id: base + 1, animal_id: base + 11, description: 'DEMO - nail trim' };
    const second = { ...common, consult_id: base + 2, animal_id: base + 12, description: 'DEMO - anal glands' };
    results.push(addTechAppt(first, location, ['Demo Luna', 'K9']));
    results.push(addTechAppt(second, location, ['Demo Milo', 'K9']));
    results.push(addTechAppt(second, location, ['Demo Milo', 'K9']));
  }
  console.log(JSON.stringify({ event: 'tech_family_preview', results }));
  return results;
}
