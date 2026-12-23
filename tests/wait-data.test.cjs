const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/Cron-Jobs/WaitData.js'), 'utf8');

function getWaitTimes(chEstimate, wcEstimate) {
  const rooms = { CH: 3, WC: 1 };
  const estimates = { CH: chEstimate, WC: wcEstimate };
  const sheets = Object.keys(rooms).flatMap(location => [
    {
      getName: () => location,
      getRange: () => ({ getValue: () => '3' }),
    },
    {
      getName: () => `${location} Wait List`,
      getRange: range => {
        assert.equal(range, 'C2:D4');
        return {
          getValues: () => [[2, 'Currently Accepting Walk-ins'], [1, ''], [estimates[location], '']],
        };
      },
    },
  ]);
  const context = vm.createContext({
    CH_SHEET_NAME: 'CH',
    WC_SHEET_NAME: 'WC',
    UA_LOC_MAX_ROOMS_CELL_COORDS: new Map([['CH', 'A1'], ['WC', 'A1']]),
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'true' }) },
  });
  vm.runInContext(source, context);
  return Object.fromEntries(Array.from(context.getWaitData(rooms, sheets), log => [log.location, log.wait_time]));
}

test('exports the midpoint of Whiteboard wait ranges in minutes', () => {
  assert.deepEqual(getWaitTimes('20 - 60', '0 - 0'), { CH: 40, WC: 0 });
  assert.deepEqual(getWaitTimes('10 - 30', '15.5-25.5'), { CH: 20, WC: 20.5 });
});

test('keeps numeric wait estimates and the existing fallback for empty cells', () => {
  assert.deepEqual(getWaitTimes(35, '25'), { CH: 35, WC: 25 });
  assert.deepEqual(getWaitTimes('', '#REF!'), { CH: 0, WC: 0 });
});
