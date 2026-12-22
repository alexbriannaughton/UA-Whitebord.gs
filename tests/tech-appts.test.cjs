const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const DEV = '13qf5G9dGt1JuGQ5CF746B_Mr4_pTLDAq48DztmcSid52xVgKNwotZEo8';
const rich = (text = '', url = null) => ({ getText: () => String(text), getLinkUrl: () => url, getRuns() { return [this]; } });
class Sheet {
  constructor() {
    this.cells = Array.from({ length: 60 }, () => Array.from({ length: 20 }, () => ({ value: '', rich: rich(), color: '#ffffff' })));
    this.metadata = []; this.writes = 0;
  }
  getMaxColumns() { return 20; }
  getRange(row, col, rows = 1, cols = 1) {
    if (typeof row === 'string') {
      const wholeRow = row.match(/^(\d+):(\d+)$/);
      if (wholeRow) {
        const range = new Range(this, Number(wholeRow[1]), 1, Number(wholeRow[2]) - Number(wholeRow[1]) + 1, this.getMaxColumns());
        range.wholeRow = true;
        return range;
      }
      const m = row.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
      const n = s => [...s].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0);
      col = n(m[1]); rows = Number(m[4]) - Number(m[2]) + 1; cols = n(m[3]) - col + 1; row = Number(m[2]);
    }
    return new Range(this, row, col, rows, cols);
  }
  createDeveloperMetadataFinder() {
    let key;
    return { withKey(value) { key = value; return this; }, find: () => this.metadata.filter(m => m.key === key) };
  }
}
class Range {
  constructor(sheet, row, col, rows, cols) { Object.assign(this, { sheet, row, col, rows, cols }); }
  data() { return this.sheet.cells.slice(this.row - 1, this.row - 1 + this.rows).map(r => r.slice(this.col - 1, this.col - 1 + this.cols)); }
  getRow() { return this.row; }
  getColumn() { return this.col; }
  getNumRows() { return this.rows; }
  getNumColumns() { return this.cols; }
  getValues() { return this.data().map(r => r.map(c => c.value)); }
  getRichTextValues() { return this.data().map(r => r.map(c => c.rich)); }
  getBackgrounds() { return this.data().map(r => r.map(c => c.color)); }
  offset(row, col, rows = this.rows, cols = this.cols) { return new Range(this.sheet, this.row + row, this.col + col, rows, cols); }
  setRichTextValues(values) {
    if (this.sheet.failWriteOnce) { this.sheet.failWriteOnce = false; throw Error('Synthetic sheet write failure'); }
    this.data().forEach((r, i) => r.forEach((c, j) => { c.rich = values[i][j]; c.value = c.rich.getText(); }));
    this.sheet.writes++; return this;
  }
  setBackground(color) {
    if (this.sheet.failColorOnce) { this.sheet.failColorOnce = false; throw Error('Synthetic color failure'); }
    const normalized = ({ orange: '#ffa500', yellow: '#ffff00' })[color] || color.toLowerCase();
    this.data().flat().forEach(c => { c.color = normalized; }); return this;
  }
  setWrap() { return this; }
  clearContent() { this.data().flat().forEach(c => { c.value = ''; c.rich = rich(); }); return this; }
  addDeveloperMetadata(key, value) {
    if (!this.wholeRow) throw Error('Adding developer metadata to arbitrary ranges is not currently supported');
    assert.equal(this.col, 1); assert.equal(this.cols, this.sheet.getMaxColumns());
    const sheet = this.sheet, row = this.row;
    const metadata = { key, value, getValue() { return this.value; }, getLocation: () => ({ getRow: () => sheet.getRange(row, 1, 1, 20) }),
      setValue(value) {
        if (sheet.failCommitOnce && !JSON.parse(value).pending) { sheet.failCommitOnce = false; throw Error('Synthetic metadata commit failure'); }
        this.value = value; return this;
      }, remove() { sheet.metadata.splice(sheet.metadata.indexOf(this), 1); } };
    sheet.metadata.push(metadata); return this;
  }
}
function fixture() {
  const sheets = { CH: new Sheet(), WC: new Sheet() }, calls = [], logs = [];
  let locked = false;
  const context = vm.createContext({ console: { log: m => logs.push(JSON.parse(m)) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: loc => sheets[loc] }),
      newRichTextValue: () => ({ text: '', url: null, setText(v) { this.text = v; return this; }, setLinkUrl(v) { this.url = v; return this; }, build() { return rich(this.text, this.url); } }),
      DeveloperMetadataVisibility: { PROJECT: 'PROJECT' }, flush() {},
    },
    LockService: { getScriptLock: () => ({ tryLock: () => { assert.equal(locked, false); locked = true; return true; }, releaseLock: () => { locked = false; } }) },
    Utilities: { DigestAlgorithm: { SHA_256: 'sha256' }, computeDigest: (_, v) => [...crypto.createHash('sha256').update(v).digest()] },
    ScriptApp: { getScriptId: () => DEV },
    getAnimalInfo(id) { assert.equal(locked, false, 'Provider calls must occur outside the lock'); calls.push(id); return ['Pet ' + id, 'K9']; },
    convertEpochToUserTimezone: epoch => 'time-' + epoch,
  });
  for (const file of ['CONSTANTS.js', 'Helpers/Other.js', 'Webhook-Actions/TechAppts.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8'), context, { filename: file });
  }
  return { context, sheets, calls, logs, add: (a, loc = 'CH') => context.addTechAppt(a, loc),
    rows(loc = 'CH') { const start = loc === 'CH' ? 6 : 4, end = loc === 'CH' ? 21 : 11;
      return Array.from({ length: end - start + 1 }, (_, i) => sheets[loc].getRange(start + i, 11, 1, 5).getValues()[0]).filter(r => r.some(Boolean)); } };
}
const appt = (consult = 101, contact = 11, animal = consult, extra = {}) => ({ consult_id: consult, contact_id: contact, animal_id: animal,
  modified_at: consult, active: true, type_id: 19, description: 'Synthetic reason ' + consult, ...extra });

test('row metadata rejects bounded ranges even when they span the current sheet width', () => {
  const sheet = new Sheet();
  assert.throws(() => sheet.getRange(6, 1, 1, sheet.getMaxColumns()).addDeveloperMetadata('test', 'value'), /arbitrary ranges/);
  sheet.getRange('6:6').addDeveloperMetadata('test', 'value');
  assert.equal(sheet.metadata.length, 1);
});

test('same-owner pets share a multiline entry and owner link; the first arrival time stays', () => {
  const f = fixture(); f.add(appt()); f.add(appt(102)); f.add(appt(103));
  const rows = f.rows(); assert.equal(rows.length, 1); assert.equal(rows[0][0], 'time-101');
  assert.equal(rows[0][1].split('\n').length, 3); assert.match(rows[0][1], /Pet 101.*\nPet 102.*\nPet 103/s);
  assert.match(f.sheets.CH.getRange(6, 12).getRichTextValues()[0][0].getLinkUrl(), /recordclass=Contact&recordid=11$/);
  assert.equal(f.calls.length, 3); assert.equal(f.logs.filter(x => x.event === 'tech_family_written').length, 3);
});

test('different owners with identical patient names and reasons never merge', () => {
  const f = fixture(); f.context.getAnimalInfo = () => ['Same Name', 'K9'];
  f.add(appt(101, 11, 1, { description: 'Same reason' })); f.add(appt(102, 22, 2, { description: 'Same reason' }));
  assert.equal(f.rows().length, 2);
});

test('same-type families retain green or yellow after Sheets normalizes color strings', () => {
  for (const [type, expected] of [[19, '#90ee90'], [124, '#ffff00']]) {
    const f = fixture();
    f.add(appt(101, 11, 101, { type_id: type }));
    f.add(appt(102, 11, 102, { type_id: type }));
    assert.equal(f.sheets.CH.getRange(6, 11).getBackgrounds()[0][0], expected);
  }
});

test('different appointment colors still use gray for a shared family', () => {
  const f = fixture();
  f.add(appt()); f.add(appt(102, 11, 102, { type_id: 124 }));
  assert.equal(f.sheets.CH.getRange(6, 11).getBackgrounds()[0][0], '#f3f3f3');
});

test('replaying every family member performs no new provider calls or cell writes', () => {
  const f = fixture(); f.add(appt()); f.add(appt(102)); const before = f.sheets.CH.writes;
  for (let i = 0; i < 5; i++) { assert.equal(f.add(appt()).outcome, 'duplicate'); assert.equal(f.add(appt(102)).outcome, 'duplicate'); }
  assert.equal(f.calls.length, 2); assert.equal(f.sheets.CH.writes, before); assert.equal(f.rows()[0][1].split('\n').length, 2);
});

test('same owner in another location has an independent entry', () => {
  const f = fixture(); f.add(appt(), 'CH'); f.add(appt(102), 'WC'); assert.equal(f.rows('CH').length, 1); assert.equal(f.rows('WC').length, 1);
});

test('clearing the entire family allows a fresh entry despite stale row metadata', () => {
  const f = fixture(); f.add(appt()); f.add(appt(102));
  f.sheets.CH.getRange(6, 11, 1, 5).clearContent(); f.add(appt(201, 22));
  assert.equal(f.rows().length, 1); assert.match(f.rows()[0][1], /Pet 201/); assert.doesNotMatch(f.rows()[0][1], /Pet 101|Pet 102/);
  assert.equal(f.sheets.CH.metadata.length, 1);
});

test('staff edits and adjacent notes survive a family append', () => {
  const f = fixture(); f.add(appt()); const sheet = f.sheets.CH;
  const url = sheet.getRange(6, 12).getRichTextValues()[0][0].getLinkUrl();
  sheet.getRange(6, 12).setRichTextValues([[rich('Pet 101 - staff edited reason', url)]]);
  sheet.getRange(6, 15).setRichTextValues([[rich('Staff note')]]);
  const editedTime = new Date('2026-12-22T17:15:00Z');
  sheet.cells[5][10] = { value: editedTime, rich: null, color: '#ffffff' };
  f.add(appt(102)); assert.match(f.rows()[0][1], /^Pet 101 - staff edited reason\n/); assert.equal(f.rows()[0][4], 'Staff note');
  assert.equal(f.rows()[0][0], editedTime);
});

test('clearing only the patient cell also retires the family and lets the row be reused', () => {
  const f = fixture(); f.add(appt()); f.add(appt(102)); f.sheets.CH.getRange(6, 12).clearContent();
  f.add(appt(201, 22)); assert.equal(f.rows().length, 1); assert.equal(f.rows()[0][0], 'time-201');
  assert.match(f.rows()[0][1], /Pet 201/); assert.doesNotMatch(f.rows()[0][1], /Pet 101|Pet 102/);
});

test('another arrival during the name lookup is preserved by the fresh locked read', () => {
  const f = fixture(); const load = f.context.getAnimalInfo; let arrived = false;
  f.context.getAnimalInfo = id => { if (!arrived) { arrived = true; f.add(appt(102)); } return load(id); };
  f.add(appt()); assert.equal(f.rows().length, 1); assert.match(f.rows()[0][1], /Pet 102.*\nPet 101/s);
});

test('a failed append write is retried without losing or duplicating members', () => {
  const f = fixture(); f.add(appt()); f.sheets.CH.failWriteOnce = true;
  assert.throws(() => f.add(appt(102)), /sheet write failure/); assert.equal(f.rows()[0][1].split('\n').length, 1);
  f.add(appt(102)); f.add(appt(102)); assert.equal(f.rows()[0][1].split('\n').length, 2);
});

test('a failed final metadata commit recovers the displayed family on replay', () => {
  const f = fixture(); f.add(appt()); f.sheets.CH.failCommitOnce = true;
  assert.throws(() => f.add(appt(102)), /metadata commit failure/);
  f.add(appt(102)); assert.equal(f.rows().length, 1); assert.equal(f.rows()[0][1].split('\n').length, 2);
  assert.equal(JSON.parse(f.sheets.CH.metadata[0].getValue()).pending, undefined);
});

test('legacy single-visit entries are adopted only when their own owner ID arrives', () => {
  const f = fixture(); const prefix = vm.runInContext('SITE_PREFIX', f.context);
  f.sheets.CH.getRange(6, 11, 1, 2).setRichTextValues([[rich('old time'), rich('Legacy pet - staff reason', prefix + '/?recordclass=Consult&recordid=101')]]);
  f.add(appt()); f.add(appt(102)); assert.equal(f.rows().length, 1); assert.equal(f.rows()[0][0], 'old time');
  assert.match(f.rows()[0][1], /^Legacy pet - staff reason\nPet 102/);
});

test('a family can append when there is no empty row, while an unrelated owner cannot overwrite one', () => {
  const f = fixture(); f.add(appt());
  for (let row = 7; row <= 21; row++) f.sheets.CH.getRange(row, 12).setRichTextValues([[rich('Occupied')]]);
  f.add(appt(102)); assert.equal(f.rows()[0][1].split('\n').length, 2);
  assert.equal(f.add(appt(201, 22)).outcome, 'full'); assert.equal(f.rows().length, 16);
});

test('orange TNT/AGE priority remains visible when another family member is added', () => {
  const f = fixture(); const type = vm.runInContext('EZYVET_AGE_TNT_APPT_TYPE_ID', f.context);
  f.add(appt(101, 11, 101, { type_id: type })); f.add(appt(102)); assert.equal(f.sheets.CH.getRange(6, 11).getBackgrounds()[0][0], '#ffa500');
});

test('a failed orange priority write is repaired on replay without duplicating the patient', () => {
  const f = fixture(); f.add(appt()); const type = vm.runInContext('EZYVET_AGE_TNT_APPT_TYPE_ID', f.context);
  const second = appt(102, 11, 102, { type_id: type }); f.sheets.CH.failColorOnce = true;
  assert.throws(() => f.add(second), /color failure/); f.add(second);
  assert.equal(f.rows()[0][1].split('\n').length, 2); assert.equal(f.sheets.CH.getRange(6, 11).getBackgrounds()[0][0], '#ffa500');
});

test('invalid or missing identities fail before any sheet mutation', () => {
  const f = fixture(); assert.throws(() => f.add(appt(101, 0)), /identity/);
  f.context.getAnimalInfo = () => ['', undefined]; assert.throws(() => f.add(appt()), /name unavailable/);
  assert.equal(f.rows().length, 0); assert.equal(f.sheets.CH.metadata.length, 0);
});

test('owner changes on a replay fail visibly without changing the existing family', () => {
  const f = fixture(); f.add(appt()); assert.throws(() => f.add(appt(101, 22)), /owner changed/); assert.equal(f.rows().length, 1);
});

test('DEV preview writes two synthetic families and can be rerun without duplicating pets', () => {
  const f = fixture(); f.context.previewTechFamilyOnDev(); f.context.previewTechFamilyOnDev();
  assert.equal(f.calls.length, 0);
  for (const loc of ['CH', 'WC']) { assert.equal(f.rows(loc).length, 1); assert.equal(f.rows(loc)[0][1].split('\n').length, 2); }
});

test('DEV preview and synthetic provider overrides are rejected in production', () => {
  const f = fixture(); f.context.ScriptApp.getScriptId = () => 'production';
  assert.throws(() => f.context.previewTechFamilyOnDev(), /development/);
  assert.throws(() => f.context.addTechAppt(appt(), 'CH', ['Demo', 'K9']), /development/);
  assert.equal(f.rows().length, 0); assert.equal(f.calls.length, 0);
});
