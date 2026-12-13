// Offline regression tests: no Google account, PayPal credentials, or network needed.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const source = fs.readFileSync(__dirname + '/google-apps-script.js', 'utf8');
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const fields = {firstName:'One', lastName:'Camper', email:'parent@example.com', phone:'+1 (212) 555-1234',
  gender:'Female', grade:'8th', tshirt:'M', state:'New York', coordinator:'Yes',
  pastor:'Pastor A', waiver:'Yes', release:'Yes', zipline:'No'};
const activityOptions = {
  activities1:['Climbing Towers','Pedal Carts','Archery','Giant Swing','Rappelling','Giant Ladder','Axe Throwing','Not Interested'],
  activities2:['Basketball','Soccer','Volleyball','Chess','Checkers','Not Interested']
};
const defaultActivities = {activities1:['Archery'],activities2:['Chess']};
const familyRegistrants = () => [
  {...fields, ...defaultActivities},
  {...fields, firstName:'Two', grade:'10th', activities1:['Giant Swing'], activities2:['Soccer']}
];
const token = n => n.toString(16).padStart(64, '0');
const C = {status:14, order:15, id:18, hash:19, capture:20, checked:21, error:22,
  lease:23, until:24, key:25, started:26, requested:27, history:28, context:29};

function fixture(sheetId = 0) {
  const rows = [], orders = new Map(), keys = new Map(), calls = [], warnings = [];
  const properties = {PAYPAL_CLIENT_ID:'client', PAYPAL_CLIENT_SECRET:'secret',
    PAYPAL_MERCHANT_ID:'merchant', SPREADSHEET_ID:'sheet', PAYPAL_ENV:'sandbox'};
  let locked = false, maxColumns = 26, maxRows = 1000, now = Date.now(), sequence = 0;
  const f = {rows, orders, properties, calls, warnings, beforeRequest:null, afterRequest:null, flushFailure:false};
  const sheet = {
    getSheetId:() => sheetId,
    getMaxColumns:() => maxColumns,
    insertColumnsAfter:(after, count) => { assert.equal(after, maxColumns); maxColumns += count; },
    getLastColumn:() => rows.reduce((last, row) => Math.max(last, row.findLastIndex(value => value !== '' && value != null) + 1), 0),
    getMaxRows:() => maxRows,
    insertRowsAfter:(after, count) => { assert.equal(after, maxRows); maxRows += count; },
    getLastRow:() => rows.length,
    appendRow:row => rows.push(row.slice()),
    getDataRange:() => ({getValues:() => rows.map(r => Array.from({length:Math.max(...rows.map(v => v.length))}, (_,i) => r[i] ?? ''))}),
    getRangeList:cells => ({setValue:value => {
      for (const cell of cells) {
        const [, letters, row] = /^([A-Z]+)(\d+)$/.exec(cell);
        const col = [...letters].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0);
        sheet.getRange(Number(row), col).setValue(value);
      }
    }}),
    getRange:(row, col, height = 1, width = 1) => {
      assert(col + width - 1 <= maxColumns);
      const write = values => {
        assert.equal(values.length, height, 'setValues row count must match');
        values.forEach((v, i) => {
          assert.equal(v.length, width, 'setValues column count must match');
          rows[row - 1 + i] ||= [];
          v.forEach((value, j) => rows[row - 1 + i][col - 1 + j] = value);
        });
      };
      return {
        getValues:() => Array.from({length:height}, (_, i) =>
          Array.from({length:width}, (_, j) => rows[row - 1 + i]?.[col - 1 + j] ?? '')),
        setValue:value => write([[value]]), setValues:write
      };
    }
  };
  f.sheet = sheet;
  f.sheets = [sheet];
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const ctx = {Date:Clock, console:{warn:message => warnings.push(message)},
    PropertiesService:{getScriptProperties:() => ({getProperty:key => properties[key], setProperty:(key,v) => properties[key] = v})},
    SpreadsheetApp:{openById:() => ({getSheets:() => f.sheets, getSheetById:id => f.sheets.find(s => s.getSheetId() === id) || null}), flush:() => { if (f.flushFailure) throw Error('flush failed'); }},
    LockService:{getScriptLock:() => ({tryLock:() => { if (locked) return false; locked = true; return true; }, releaseLock:() => { locked = false; }})},
    Utilities:{getUuid:() => crypto.randomUUID(), DigestAlgorithm:{SHA_256:'SHA256'},
      computeDigest:(_,v) => [...crypto.createHash('sha256').update(v).digest()], base64Encode:v => Buffer.from(v).toString('base64')},
    ContentService:{MimeType:{JSON:'json'}, createTextOutput:s => ({setMimeType:() => JSON.parse(s)})}
  };
  vm.createContext(ctx);
  vm.runInContext(source, ctx);
  f.transport = ctx.paypal;
  f.ctx = ctx;
  f.advance = ms => now += ms;
  f.publicCall = (action, n = 1, data = {}) => ctx.doPost({postData:{contents:JSON.stringify({action, token:token(n), paymentVersion:3, ...data})}});
  f.call = (action, n = 1, data = {}) => {
    // These actions are used to exercise and seed registrations from before Zelle-only.
    if (['createOrder','coordinatorPayment'].includes(action) && !Object.hasOwn(data, 'paymentVersion')) {
      try { return ctx.withPayment(ctx.hashToken(token(n)), ctx.config(), ctx[action]); }
      catch (error) { return {ok:false, error:error.message}; }
    }
    return f.publicCall(action, n, action === 'zellePayment' ? {screenshotSent:true, ...data} : data);
  };
  f.row = (n = 1) => rows.find(row => row[C.hash] === ctx.hashToken(token(n)));
  f.familyRows = code => {
    const col = rows[0]?.indexOf('Family Payment Code') ?? -1;
    return col === -1 ? [] : rows.slice(1).filter(row => row[col] === code);
  };
  // Seed a registration saved before the $225 Zelle-only form was released.
  f.register = (n = 1, overrides = {}) => {
    const data = {...fields, ...overrides};
    if (!f.row(n)) {
      ctx.locked(() => ctx.registrationSheet(ctx.config()));
      const savedRow = {values:{13:ctx.legacySelectedActivity(data, true)}};
      const values = [new Clock().toISOString(), ...ctx.validateRegistration(data, true, savedRow),
        'Pending','','','',ctx.Utilities.getUuid(),ctx.hashToken(token(n))];
      while (values.length < 30) values.push('');
      sheet.appendRow(values);
    }
    const result = f.call('register', n, data);
    assert.equal(result.ok, true, JSON.stringify(result));
    return result;
  };
  f.order = (n = 1) => orders.get(f.row(n)[C.order]);
  f.create = (n = 1) => {
    const result = f.call('createOrder', n);
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.orderId;
  };
  f.complete = order => {
    order.status = 'COMPLETED';
    order.purchase_units[0].payments = {captures:[{id:'CAPTURE' + order.id,
      status:'COMPLETED', amount:clone(order.purchase_units[0].amount), create_time:new Clock().toISOString()}]};
  };
  ctx.paypal = (path, method = 'get', body, requestId, c) => {
    assert.equal(locked, false, 'PayPal must never run under the global script lock');
    calls.push({path, method, body:body && clone(body), requestId});
    if (f.beforeRequest) f.beforeRequest({path, method, body, requestId});
    let result;
    if (path === '/v2/checkout/orders' && method === 'post') {
      assert(requestId, 'creation requires an idempotency key');
      if (!keys.has(requestId)) {
        const order = {id:'ORDER' + (++sequence), status:'CREATED', intent:body.intent,
          purchase_units:clone(body.purchase_units)};
        keys.set(requestId, order.id);
        orders.set(order.id, order);
      }
      result = orders.get(keys.get(requestId));
    } else {
      const id = path.split('/')[4];
      const order = orders.get(id);
      if (!order) throw Error('PayPal request failed (HTTP 404).');
      if (path.endsWith('/capture')) {
        assert(requestId, 'capture requires an idempotency key');
        f.complete(order);
      }
      result = method === 'patch' ? {} : order;
    }
    if (f.afterRequest) f.afterRequest({path, method, body, requestId, result});
    return clone(result);
  };
  f.count = method => calls.filter(c => method === 'capture' ? c.path.endsWith('/capture') : c.method === method).length;
  return f;
}

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name); throw e; }
}

test('registration retries, sibling records, server-owned IDs and status', () => {
  const f = fixture();
  const data = {...fields, ...defaultActivities};
  const first = f.call('register', 1, {...data, paymentStatus:'Paid', registrationId:'fake'});
  assert.equal(first.ok, true);
  assert.equal(first.paid, false);
  assert.notEqual(first.registrationId, 'fake');
  assert.equal(f.call('register', 1, data).registrationId, first.registrationId);
  assert.notEqual(f.call('register', 2, data).registrationId, first.registrationId);
  assert.equal(f.rows.length, 3);
  assert.equal(f.call('status', 3).ok, false);
  assert.equal(f.call('register', 3, {token:[], ...data}).ok, false);
});

test('one family save writes each participant together with the same server-generated payment code', () => {
  const f = fixture();
  for (const key of Object.keys(f.properties).filter(key => key.startsWith('PAYPAL_'))) delete f.properties[key];
  const registrants = familyRegistrants();
  const writes = [];
  const originalRange = f.sheet.getRange;
  f.sheet.getRange = (row, col, height, width) => {
    const range = originalRange(row, col, height, width);
    const write = range.setValues;
    range.setValues = values => {
      if (row > 1) writes.push({row, col, height, width});
      return write(values);
    };
    return range;
  };
  const saved = f.publicCall('register', 1, {registrants, familyPaymentCode:'MFM-FAKE00', amount:'0.01', paymentStatus:'Paid'});
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.match(saved.familyPaymentCode, /^MFM-[0-9A-F]{6}$/);
  assert.notEqual(saved.familyPaymentCode, 'MFM-FAKE00');
  assert.equal(saved.registrationId, saved.familyPaymentCode);
  assert.deepEqual(saved.participants, ['One Camper','Two Camper']);
  assert.equal(saved.registrationAmount, '450.00');
  assert.equal(saved.zelleSelected, true);
  assert.equal(saved.zelleReported, false);
  assert.equal(saved.paid, false);
  assert.equal(writes.length, 1, 'family rows are written in a single operation');
  assert.equal(writes[0].height, registrants.length);
  assert.equal(writes[0].row, 2);
  assert.equal(writes[0].col, 1);
  const family = f.familyRows(saved.familyPaymentCode);
  assert.equal(family.length, 2);
  assert.deepEqual(family.map(row => row[C.status]), ['Zelle Pending','Zelle Pending']);
  assert.deepEqual(family.map(row => row.slice(1, 3)), [['One','Camper'],['Two','Camper']]);
  assert.equal(family[0][13], 'Retreat Activities 1: Archery | Retreat Activities 2: Chess');
  assert.equal(family[1][13], 'Retreat Activities 1: Giant Swing | Retreat Activities 2: Soccer');
  assert.equal(new Set(family.map(row => row[C.id])).size, family.length);
  assert.equal(f.publicCall('status', 1).familyPaymentCode, saved.familyPaymentCode);
  assert.equal(f.publicCall('selectZelle', 1).familyPaymentCode, saved.familyPaymentCode);
  assert.equal(f.publicCall('status', 3, {familyPaymentCode:saved.familyPaymentCode}).ok, false);
  const getUuid = f.ctx.Utilities.getUuid;
  f.ctx.Utilities.getUuid = () => {
    f.ctx.Utilities.getUuid = getUuid;
    return saved.familyPaymentCode.slice(4).toLowerCase() + '00-0000-4000-8000-000000000000';
  };
  const second = f.publicCall('register', 2, {registrants});
  assert.equal(second.ok, true);
  assert.notEqual(second.familyPaymentCode, saved.familyPaymentCode);
  assert.equal(f.familyRows(second.familyPaymentCode).length, 2);
  assert.equal(f.calls.length, 0);
});

test('family lookup survives sheet sorting and places its code after organizer columns', () => {
  const f = fixture();
  const registrants = familyRegistrants();
  f.register(9);
  f.sheet.insertColumnsAfter(f.sheet.getMaxColumns(), 2);
  f.rows[0][30] = 'Notes';
  f.rows[0][31] = 'Organizer Formula';
  f.row(9)[30] = 'Keep this note';
  f.row(9)[31] = '=A2';
  const saved = f.publicCall('register', 1, {registrants});
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(Array.from(f.rows[0].slice(30)), ['Notes','Organizer Formula','Family Payment Code']);
  const [first, second] = f.familyRows(saved.familyPaymentCode);
  first[30] = 'First participant note';
  second[30] = 'Second participant note';
  const legacy = f.row(9);
  f.rows.splice(1, 3, second, legacy, first);
  assert.deepEqual(f.publicCall('status', 1).participants, ['One Camper','Two Camper']);
  assert.equal(f.publicCall('register', 1, {registrants}).familyPaymentCode, saved.familyPaymentCode);
  assert.equal(f.publicCall('zellePayment', 1, {screenshotSent:true}).zelleReported, true);
  assert.equal(f.row(9)[C.status], 'Pending');
  assert.deepEqual(f.row(9).slice(30, 32), ['Keep this note','=A2']);
  assert.deepEqual(f.familyRows(saved.familyPaymentCode).map(row => row[30]), ['Second participant note','First participant note']);
});

test('exact family submission retries reuse the same payment code and reject changed participants', () => {
  const f = fixture();
  const registrants = familyRegistrants();
  const saved = f.publicCall('register', 1, {registrants});
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const snapshot = clone(f.rows);
  assert.equal(f.publicCall('register', 1, {registrants:clone(registrants)}).familyPaymentCode, saved.familyPaymentCode);
  for (const changed of [[registrants[0]], [...registrants, {...registrants[0], firstName:'Third'}],
    [registrants[0], {...registrants[1], firstName:'Changed'}]]) {
    assert.equal(f.publicCall('register', 1, {registrants:changed}).ok, false);
  }
  assert.deepEqual(clone(f.rows), snapshot);
  assert.equal(f.publicCall('register', 1, {...fields, ...defaultActivities}).ok, false,
    'a legacy-shaped retry cannot update one member of a saved family');
  assert.deepEqual(clone(f.rows), snapshot);
});

test('a family saved with multiple choices can retry only with the same participant details', () => {
  const f = fixture();
  const registrants = familyRegistrants();
  const saved = f.publicCall('register', 1, {registrants});
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const family = f.familyRows(saved.familyPaymentCode);
  family[1][13] = 'Retreat Activities 1: Climbing Towers, Giant Swing | Retreat Activities 2: Soccer, Chess';
  const snapshot = clone(f.rows);
  const historical = [registrants[0], {...registrants[1], activities1:['Giant Swing','Climbing Towers'],
    activities2:['Chess','Soccer']}];
  assert.equal(f.publicCall('status', 1).familyPaymentCode, saved.familyPaymentCode);
  assert.equal(f.publicCall('register', 1, {registrants:historical}).familyPaymentCode, saved.familyPaymentCode);
  assert.equal(f.publicCall('register', 2, {registrants:historical}).ok, false);
  assert.equal(f.publicCall('register', 1, {registrants:[historical[0], {...historical[1], grade:'11th'}]}).ok, false);
  assert.equal(f.publicCall('register', 1, {registrants:[historical[0], {...historical[1], activities2:['Chess']}]}).ok, false);
  assert.equal(f.publicCall('register', 1, {registrants:[{...historical[0], firstName:'Changed'}, historical[1]]}).ok, false);
  assert.deepEqual(clone(f.rows), snapshot);
});

test('one invalid participant leaves the entire family unsaved', () => {
  const f = fixture();
  const registrants = familyRegistrants();
  f.register(9);
  const existing = clone(f.row(9).slice(0, 30));
  for (const invalid of [null, [], {}, 'One Camper', [null], [registrants[0], 42],
    [registrants[0], {...registrants[1], activities2:[]}], [registrants[0], {...registrants[1], waiver:'No'}],
    [registrants[0], {...registrants[1], activities1:['Archery','Giant Swing']}],
    [registrants[0], {...registrants[1], activities2:['Basketball','Soccer']}]]) {
    const result = f.publicCall('register', 1, {registrants:invalid});
    assert.equal(result.ok, false, JSON.stringify(invalid));
    assert.equal(f.rows.length, 2);
    assert.deepEqual(f.row(9).slice(0, 30), existing);
  }
});

test('a family accepts up to ten participants and keeps the same code after a lost save response', () => {
  const f = fixture();
  const registrants = Array.from({length:10}, (_, i) => ({...fields, ...defaultActivities, firstName:'Participant '+(i+1)}));
  assert.equal(f.publicCall('register', 1, {registrants:[...registrants, fields]}).ok, false);
  assert(f.rows.length <= 1);
  f.flushFailure = true;
  assert.equal(f.publicCall('register', 1, {registrants}).ok, false);
  f.flushFailure = false;
  const code = f.rows[1][f.rows[0].indexOf('Family Payment Code')];
  assert.match(code, /^MFM-[0-9A-F]{6}$/);
  const retried = f.publicCall('register', 1, {registrants});
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.familyPaymentCode, code);
  assert.equal(retried.registrationAmount, '2250.00');
  assert.equal(retried.participants.length, 10);
  assert.equal(f.rows.length, 11);
});

test('family reporting requires a screenshot confirmation and preserves already verified payments', () => {
  const f = fixture();
  const saved = f.publicCall('register', 1, {registrants:familyRegistrants()});
  assert.equal(saved.ok, true, JSON.stringify(saved));
  for (const value of [undefined, null, false, 1, 'true']) {
    assert.equal(f.publicCall('zellePayment', 1, {screenshotSent:value}).ok, false);
    assert.deepEqual(f.familyRows(saved.familyPaymentCode).map(row => row[C.status]), ['Zelle Pending','Zelle Pending']);
  }
  assert.equal(f.publicCall('zellePayment', 2, {screenshotSent:true, familyPaymentCode:saved.familyPaymentCode}).ok, false);
  const [first, second] = f.familyRows(saved.familyPaymentCode);
  first[C.status] = 'Paid';
  first[17] = '225.00';
  const partial = f.publicCall('status', 1);
  assert.equal(partial.paid, false);
  assert.equal(partial.zelleReported, false);
  assert.equal(partial.familyPaymentUnderReview, true);
  const reported = f.publicCall('zellePayment', 1, {screenshotSent:true});
  assert.equal(reported.ok, true, JSON.stringify(reported));
  assert.equal(reported.zelleReported, true);
  assert.equal(reported.paid, false);
  assert.deepEqual(f.familyRows(saved.familyPaymentCode).map(row => row[C.status]), ['Paid','Zelle']);
  assert.equal(f.familyRows(saved.familyPaymentCode)[0][17], '225.00');
  assert.deepEqual(f.publicCall('zellePayment', 1, {screenshotSent:true}), reported);
  assert.equal(f.publicCall('status', 1).zelleReported, true);
  // Re-read the row after a ranged write so the fixture can model either mutation style.
  const secondRow = f.familyRows(saved.familyPaymentCode).find(row => row[C.id] === second[C.id]);
  secondRow[C.status] = 'Paid';
  secondRow[17] = '225.00';
  assert.equal(f.publicCall('status', 1).paid, true);
  assert.equal(f.publicCall('zellePayment', 1, {screenshotSent:true}).paid, true);
  assert.deepEqual(f.familyRows(saved.familyPaymentCode).map(row => row[C.status]), ['Paid','Paid']);
  assert.equal(f.calls.length, 0);
});

test('all required fields, enums, types and length limits are validated server-side', () => {
  const {zipline, ...details} = fields;
  const data = {...details, ...defaultActivities};
  for (const field of Object.keys(details)) {
    for (const bad of ['', ' ', null, [], {}, 42, true, 'x'.repeat(301), 'x\ny']) {
      const f = fixture();
      assert.equal(f.call('register', 1, {...data, [field]:bad}).ok, false, field + ': ' + JSON.stringify(bad));
      assert.equal(f.rows.length, 1);
    }
  }
  for (const field of ['gender','grade','tshirt','state','coordinator','waiver','release']) {
    const f = fixture();
    assert.equal(f.call('register', 1, {...data, [field]:'invalid choice'}).ok, false);
  }
  for (const bad of ['1234', '2125551234 junk', '+1234567890123456']) {
    assert.equal(fixture().call('register', 1, {...data, phone:bad}).ok, false);
  }
  assert.equal(fixture().call('register', 1, {...data, email:'bad@address'}).ok, false);
});

test('waiver and release must both be Yes before saving a registration', () => {
  for (const [waiver, release] of [['No','No'],['No','Yes'],['Yes','No']]) {
    const f = fixture();
    const result = f.call('register', 1, {...fields, ...defaultActivities, waiver, release});
    assert.equal(result.ok, false);
    assert.match(result.error, /complete the Retreat Release Waiver forms and select Yes/);
    assert.equal(f.rows.length, 1, 'a declined confirmation cannot save a registration');
    assert.equal(f.orders.size, 0);
  }
  const f = fixture(); assert.equal(f.call('register', 1, {...fields, ...defaultActivities}).ok, true);
  assert.equal(f.row()[11], 'Yes'); assert.equal(f.row()[12], 'Yes');
  const saved = clone(f.row());
  assert.equal(f.call('register', 1, {...fields, ...defaultActivities, waiver:'No', release:'No'}).ok, false);
  assert.deepEqual(clone(f.row()), saved, 'an invalid retry cannot alter a saved confirmation');
});

test('formula escaping and malformed/oversized requests', () => {
  const f = fixture(); f.register(1, {firstName:'=IMPORTXML("x")'});
  assert.equal(f.row()[1][0], "'");
  assert.equal(f.ctx.doPost({postData:{contents:'null'}}).ok, false);
  const oversized = JSON.stringify({action:'status', token:token(1), padding:'x'.repeat(32000)});
  assert.equal(f.ctx.doPost({postData:{contents:oversized}}).error, 'Invalid registration request.');
  assert.equal(f.ctx.doPost({postData:{contents:'{'}}).ok, false);
});

test('each activity section accepts its listed choices and Not Interested', () => {
  for (const [group, options] of Object.entries(activityOptions)) {
    for (const activity of options) {
      const f = fixture();
      const data = {...fields, ...defaultActivities, [group]:[activity]};
      const result = f.call('register', 1, data);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(f.rows[0][13], 'Outdoor Activities');
      assert.equal(f.row()[13], 'Retreat Activities 1: '+data.activities1[0]+' | Retreat Activities 2: '+data.activities2[0]);
      assert.equal(f.call('selectZelle').ok, true);
      assert.equal(f.call('register', 1, data).registrationId, result.registrationId);
      assert.equal(f.rows.length, 2);
    }
  }
});

test('earlier saved multiple selections can be replayed without changing a pending record', () => {
  const f = fixture();
  const result = f.call('register', 1, {...fields, ...defaultActivities});
  assert.equal(result.ok, true);
  f.row()[13] = 'Retreat Activities 1: Climbing Towers, Archery | Retreat Activities 2: Basketball, Checkers';
  const before = clone(f.rows);
  const data = {...fields, activities1:['Archery','Climbing Towers'], activities2:['Checkers','Basketball']};
  assert.equal(f.call('status').registrationId, result.registrationId);
  assert.equal(f.call('register', 1, data).registrationId, result.registrationId);
  assert.match(f.call('register', 1, {...data, firstName:'Changed'}).error, /Choose exactly one .*Retreat Activities 1/);
  assert.match(f.call('register', 1, {...data, activities2:['Basketball']}).error, /Choose exactly one .*Retreat Activities 1/);
  assert.match(f.call('register', 2, data).error, /Choose exactly one .*Retreat Activities 1/);
  assert.deepEqual(clone(f.rows), before);
});

test('both activity sections require exactly one valid selection', () => {
  for (const [group, own, second, other] of [['activities1','Archery','Giant Swing','Chess'],
    ['activities2','Chess','Soccer','Archery']]) {
    for (const invalid of [undefined,null,'',[],own,[other],['Other activities'],[42],{},[own,own],[own,'Not Interested'],[own,second]]) {
      const f = fixture();
      const result = f.call('register', 1, {...fields, ...defaultActivities, [group]:invalid});
      assert.equal(result.ok, false, group + ': ' + JSON.stringify(invalid));
      assert.match(result.error, new RegExp('Retreat Activities '+group.slice(-1)));
      assert.equal(f.rows.length, 1);
    }
    const f = fixture();
    assert.equal(f.call('register', 1, {...fields, ...defaultActivities}).ok, true);
    const before = clone(f.rows);
    assert.match(f.call('register', 1, {...fields, ...defaultActivities, [group]:[own,second]}).error,
      new RegExp('Choose exactly one .*Retreat Activities '+group.slice(-1)));
    assert.deepEqual(clone(f.rows), before);
  }
});

test('single-activity forms can retry an existing choice but cannot create or overwrite grouped records', () => {
  const f = fixture();
  const old = {...fields, activity:'Archery'};
  const existing = f.register(1, old);
  f.row()[C.context]='zelle:225.00';
  assert.equal(f.call('selectZelle').ok, true);
  assert.equal(f.call('register', 1, old).registrationId, existing.registrationId);
  assert.equal(f.call('register', 1, {...old, activity:'Chess'}).ok, false);
  assert.match(f.call('register', 2, old).error, /Refresh the page/);
  const grouped = f.call('register', 2, {...fields, ...defaultActivities});
  assert.equal(grouped.ok, true);
  assert.match(f.call('register', 2, old).error, /each activity section/);
  assert.equal(f.row(2)[13], 'Retreat Activities 1: Archery | Retreat Activities 2: Chess');
  assert.equal(f.rows.length, 3);
});

test('old outdoor sports headers and selections survive while outdated fresh forms are rejected', () => {
  const f = fixture(); f.register(1, {sports:['Basketball','Soccer']});
  f.rows[0][13] = 'Outdoor Sports';
  delete f.properties.REGISTRATION_TAB_sheet;
  assert.equal(f.call('status').ok, true);
  assert.equal(f.rows[0][13], 'Outdoor Activities');
  assert.equal(f.row()[13], 'Basketball, Soccer');
  assert.equal(f.call('register', 1, {...fields, paymentVersion:2, sports:['Basketball','Soccer']}).ok, true);
  const stale = f.call('register', 2, {...fields, paymentVersion:2, sports:[]});
  assert.equal(stale.ok, false);
  assert.match(stale.error, /Refresh the page/);
  assert.equal(f.rows.length, 2);
});

test('historical zip line answers migrate without moving payment data or organizer notes', () => {
  const f=fixture();f.register();f.register(2,{zipline:'Yes'});
  f.rows[0][13]='Zipline';f.rows[1][13]='No';f.rows[2][13]='Yes';
  f.rows[0][30]='Notes';f.rows[1][30]='Keep this note';
  f.rows[2][C.status]='Paid';f.rows[2][17]='200.00';
  const before=clone(f.rows);
  assert.equal(f.call('status').ok,true);
  assert.equal(f.rows[0][13],'Outdoor Activities');
  for(let i=1;i<f.rows.length;i++) {
    assert.equal(f.rows[i][13],'Zip line: '+before[i][13]);
    assert.deepEqual(clone(f.rows[i].slice(0,13)),before[i].slice(0,13));
    assert.equal(f.rows[i][C.status],before[i][C.status]);
    assert.equal(f.rows[i][17],before[i][17]);
    assert.equal(f.rows[i][30],before[i][30]);
  }
  assert.equal(f.register().ok,true,'an old form can retry its unchanged answer');
  assert.equal(f.row()[13],'Zip line: No');
  f.rows[0][13]='Zipline'; // Interrupted upgrade after values were written.
  delete f.properties.REGISTRATION_TAB_sheet;
  assert.equal(f.call('status').ok,true);assert.equal(f.row()[13],'Zip line: No');
  assert.equal(f.rows[0][13],'Outdoor Activities');
});

test('legacy 23-column sheet is upgraded without changing existing data', () => {
  const f = fixture(); f.register();
  f.rows.forEach(row => row.splice(23));
  const before = clone(f.rows[1]);
  assert.equal(f.call('status').ok, true);
  assert.equal(f.rows[0].length, 30);
  assert.deepEqual(clone(f.rows[1].slice(0,23)), before);
  f.rows[0][1] = 'Unexpected Header';
  assert.equal(f.call('register', 2, fields).ok, false);
  assert.equal(f.rows.length, 2);
});

test('checkout uses saved email, fixed amount/recipient and ignores browser order ID', () => {
  const f = fixture(); f.register(); f.register(2); f.create();
  const body = f.calls.find(c => c.method === 'post').body;
  assert.equal(body.payer.email_address, fields.email);
  assert.deepEqual(body.purchase_units[0].amount, {currency_code:'USD', value:'204.47'});
  assert.equal(body.purchase_units[0].payee.merchant_id, 'merchant');
  assert.equal(f.call('confirmPayment', 2, {paypalOrderId:f.order().id}).paid, false);
});

test('valid existing order is checked and reused, completed order does not reopen checkout', () => {
  const f = fixture(); f.register(); const id = f.create();
  assert.equal(f.create(), id);
  assert.equal(f.orders.size, 1);
  assert.equal(f.count('patch'), 1);
  f.complete(f.order());
  assert.equal(f.call('createOrder').paid, true);
  assert.equal(f.call('createOrder').paid, true);
  assert.equal(f.row()[C.status], 'Paid');
  assert.equal(f.count('capture'), 0);
});

test('recipient, amount, currency, order ID, intent and registration are checked BEFORE capture', () => {
  for (const mutate of [o => o.id = 'OTHER', o => o.intent = 'AUTHORIZE',
    o => o.purchase_units[0].custom_id = 'other', o => o.purchase_units[0].payee.merchant_id = 'other',
    o => o.purchase_units[0].amount.value = '100.00', o => o.purchase_units[0].amount.currency_code = 'EUR',
    o => o.purchase_units.push(clone(o.purchase_units[0]))]) {
    const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED'; mutate(f.order());
    assert.equal(f.call('confirmPayment').ok, false);
    assert.equal(f.count('capture'), 0);
    assert.equal(f.row()[C.status], 'Pending');
  }
});

test('pending, underpaid, overpaid, foreign or duplicate captures never confirm registration', () => {
  for (const mutate of [c => c.status = 'PENDING', c => c.amount.value = '100.00',
    c => c.amount.value = '205.00', c => c.amount.currency_code = 'EUR', c => c.id = '']) {
    const f = fixture(); f.register(); f.create(); f.complete(f.order());
    mutate(f.order().purchase_units[0].payments.captures[0]);
    assert.equal(f.call('confirmPayment').ok, false);
    assert.equal(f.row()[C.status], 'Pending');
  }
  const f = fixture(); f.register(); f.register(2); f.create(); f.complete(f.order());
  f.row(2)[C.capture] = f.order().purchase_units[0].payments.captures[0].id;
  assert.equal(f.call('confirmPayment').ok, false);
  f.row(2)[C.capture] = ''; f.row(2)[C.history] = f.order().id;
  assert.equal(f.call('confirmPayment').ok, false);
});

test('recovery captures approved Pending rows and confirmation is idempotent', () => {
  const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED';
  f.ctx.recoverPendingPayments();
  assert.equal(f.row()[C.status], 'Paid');
  assert.equal(f.row()[C.capture], 'CAPTUREORDER1');
  assert.equal(f.call('confirmPayment').paid, true);
  assert.equal(f.count('capture'), 1);
});

test('Coordinator prevents new checkout, confirmation capture, and scheduled capture', () => {
  const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED';
  assert.equal(f.call('coordinatorPayment').coordinatorReported, true);
  assert.equal(f.row()[C.status], 'Coordinator');
  assert.equal(f.call('createOrder').ok, false);
  assert.equal(f.call('confirmPayment').coordinatorReported, true);
  f.ctx.recoverPendingPayments();
  assert.equal(f.count('capture'), 0);
  assert.equal(f.orders.size, 1);
});

test('coordinator report checks an already completed payment and cannot downgrade Paid', () => {
  const f = fixture(); f.register(); f.create(); f.complete(f.order());
  assert.equal(f.call('coordinatorPayment').paid, true);
  assert.equal(f.row()[C.status], 'Paid');
  assert.equal(f.call('coordinatorPayment').paid, true);
});

test('in-flight capture blocks coordinator changes while unrelated registrations still save', () => {
  const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED';
  f.beforeRequest = ({path}) => {
    if (!path.endsWith('/capture')) return;
    assert.equal(f.call('coordinatorPayment').ok, false);
    assert.equal(f.call('createOrder').ok, false);
    f.register(2); // Would time out if a global script lock spanned the network call.
  };
  assert.equal(f.call('confirmPayment').paid, true);
  assert.equal(f.row(2)[C.status], 'Pending');
});

test('stale recovery snapshot re-reads Coordinator state before any charge', () => {
  const f = fixture();
  for (const n of [1,2]) { f.register(n); f.create(n); f.order(n).status = 'APPROVED'; }
  f.beforeRequest = ({path}) => { if (path.includes('ORDER1')) f.row(2)[C.status] = 'Coordinator'; };
  f.ctx.recoverPendingPayments();
  assert.equal(f.row(1)[C.status], 'Paid');
  assert.equal(f.row(2)[C.status], 'Coordinator');
  assert.equal(f.count('capture'), 1);
});

test('capture timeout retains marker, blocks alternate payment and safely retries same order/key', () => {
  const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED';
  let fail = true;
  f.beforeRequest = ({path}) => { if (path.endsWith('/capture') && fail) throw Error('Timeout'); };
  assert.equal(f.call('confirmPayment').ok, false);
  assert.equal(JSON.parse(f.row()[C.requested]).orderId, 'ORDER1');
  assert.equal(f.call('coordinatorPayment').ok, false);
  assert.equal(f.call('createOrder').ok, false);
  fail = false;
  assert.equal(f.call('confirmPayment').paid, true);
  const requests = f.calls.filter(c => c.path.endsWith('/capture'));
  assert.equal(requests[0].requestId, requests[1].requestId);
  assert.equal(f.orders.size, 1);
});

test('lost successful capture response is recovered by read without another capture', () => {
  const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED';
  f.afterRequest = ({path}) => { if (path.endsWith('/capture')) throw Error('Response lost'); };
  assert.equal(f.call('confirmPayment').ok, false);
  assert.equal(f.call('coordinatorPayment').paid, true);
  assert.equal(f.count('capture'), 1);
});

test('legacy pending capture also blocks coordinator reporting and another checkout', () => {
  const f = fixture(); f.register(); f.create();
  f.order().status = 'APPROVED';
  f.order().purchase_units[0].payments = {captures:[{id:'CAPTURE1', status:'PENDING'}]};
  assert.equal(f.row()[C.requested], '');
  assert.equal(f.call('coordinatorPayment').ok, false);
  assert.equal(f.call('createOrder').ok, false);
  assert.equal(f.count('capture'), 0);
});

test('voided order without payments is archived and replaced with a new creation key', () => {
  const f = fixture(); f.register(); const oldId = f.create();
  const oldKey = f.row()[C.key]; f.order().status = 'VOIDED';
  const newId = f.create();
  assert.notEqual(newId, oldId);
  assert.notEqual(f.row()[C.key], oldKey);
  assert.equal(f.row()[C.history], oldId);
  f.order().status = 'APPROVED';
  assert.equal(f.call('confirmPayment').paid, true);
  assert.equal(f.calls.find(c => c.path.endsWith('/capture')).requestId, 'capture-' + newId);
});

test('explicit expiry is verified before replacement; generic errors do not replace an order', () => {
  const f = fixture(); f.register(); f.create();
  f.beforeRequest = ({path, method}) => {
    if (path.endsWith('ORDER1') && method === 'patch') {
      const e = Error('Expired'); e.paypalIssues = ['ORDER_EXPIRED']; throw e;
    }
  };
  assert.notEqual(f.create(), 'ORDER1');
  assert.equal(f.row()[C.history], 'ORDER1');
  for (const message of ['Timeout', 'HTTP 404', 'HTTP 500']) {
    const g = fixture(); g.register(); g.create();
    g.beforeRequest = () => { throw Error(message); };
    assert.equal(g.call('createOrder').ok, false);
    assert.equal(g.orders.size, 1);
    assert.equal(g.row()[C.order], 'ORDER1');
  }
});

test('an order with payment evidence is never retired, even when voided', () => {
  const f = fixture(); f.register(); f.create(); f.complete(f.order()); f.order().status = 'VOIDED';
  assert.equal(f.call('createOrder').ok, false);
  assert.equal(f.orders.size, 1);
});

test('lost creation response retries the same idempotency key and keeps one order', () => {
  const f = fixture(); f.register();
  let lose = true;
  f.afterRequest = ({path}) => { if (path === '/v2/checkout/orders' && lose) throw Error('Response lost'); };
  assert.equal(f.call('createOrder').ok, false);
  assert.equal(f.call('coordinatorPayment').ok, false);
  assert.equal(f.row()[C.order], '');
  lose = false;
  assert.equal(f.create(), 'ORDER1');
  assert.equal(f.orders.size, 1);
  assert.equal(f.calls[0].requestId, f.calls[1].requestId);
});

test('unresolved creation beyond idempotency retention fails closed', () => {
  const f = fixture(); f.register();
  f.afterRequest = () => { throw Error('Response lost'); };
  assert.equal(f.call('createOrder').ok, false);
  f.afterRequest = null; f.advance(6 * 60 * 60 * 1000);
  assert.match(f.call('createOrder').error, /could not be recovered safely/);
  assert.equal(f.orders.size, 1);
});

test('a first authentication failure does not trap registration as an uncertain payment', () => {
  const f = fixture(); f.register();
  const authFailure = () => { const e = Error('Authentication failed'); e.requestNotSent = true; throw e; };
  f.beforeRequest = authFailure;
  assert.equal(f.call('createOrder').ok, false);
  assert.equal(f.row()[C.key], '');
  f.beforeRequest = null; f.advance(6 * 60 * 60 * 1000);
  f.create(); f.order().status = 'APPROVED';
  f.beforeRequest = ({path}) => { if (path.endsWith('/capture')) authFailure(); };
  assert.equal(f.call('confirmPayment').ok, false);
  assert.equal(f.row()[C.requested], '');
  f.beforeRequest = null;
  assert.equal(f.call('coordinatorPayment').coordinatorReported, true);
});

test('later authentication failures do not erase an earlier uncertain request', () => {
  const f = fixture(); f.register();
  f.afterRequest = () => { throw Error('Response lost'); };
  assert.equal(f.call('createOrder').ok, false);
  const key = f.row()[C.key];
  f.afterRequest = null;
  f.beforeRequest = () => { const e = Error('Authentication failed'); e.requestNotSent = true; throw e; };
  assert.equal(f.call('createOrder').ok, false);
  assert.equal(f.row()[C.key], key);
  assert.equal(f.call('coordinatorPayment').ok, false);
});

test('environment/merchant/client changes cannot silently replace an existing checkout', () => {
  for (const [key, value] of [['PAYPAL_ENV','live'],['PAYPAL_MERCHANT_ID','other'],['PAYPAL_CLIENT_ID','other']]) {
    const f = fixture(); f.register(); f.create(); f.properties[key] = value;
    assert.equal(f.call('createOrder').ok, false);
    assert.equal(f.call('confirmPayment').ok, false);
    assert.equal(f.orders.size, 1);
  }
});

test('expired operation lease can recover; active lease cannot be stolen', () => {
  const f = fixture(); f.register();
  f.row()[C.lease] = 'stopped'; f.row()[C.until] = Date.now() + 120000;
  assert.equal(f.call('status').ok, false);
  f.advance(11 * 60 * 1000);
  assert.equal(f.call('status').ok, true);
  assert.equal(f.row()[C.lease], '');
});

test('row sorting during network activity does not update another camper', () => {
  const f = fixture(); f.register(); f.register(2); f.create(); f.order().status = 'APPROVED';
  let sorted = false;
  f.beforeRequest = () => { if (!sorted) { [f.rows[1], f.rows[2]] = [f.rows[2], f.rows[1]]; sorted = true; } };
  assert.equal(f.call('confirmPayment').paid, true);
  assert.equal(f.row()[C.status], 'Paid');
  assert.equal(f.row(2)[C.status], 'Pending');
});

test('expired operations cannot capture or overwrite a newer operation', () => {
  const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED';
  f.beforeRequest = () => { f.advance(11 * 60 * 1000); f.row()[C.lease] = 'new-owner'; };
  assert.equal(f.call('confirmPayment').ok, false);
  assert.equal(f.count('capture'), 0);
  assert.equal(f.row()[C.lease], 'new-owner');
  assert.equal(f.row()[C.status], 'Pending');
});

test('recovery rotates bounded batches and logs failures without stopping other registrations', () => {
  const f = fixture();
  for (let n = 1; n <= 12; n++) { f.register(n); f.create(n); }
  f.calls.length = 0;
  f.beforeRequest = ({path}) => { if (path.endsWith('/ORDER1')) throw Error('Test error'); };
  f.ctx.recoverPendingPayments();
  assert.equal(f.calls.length, 10);
  assert.equal(f.row()[C.error], 'Test error');
  assert.equal(f.properties.RECOVERY_CURSOR, '10');
  f.ctx.recoverPendingPayments();
  assert(f.row(12)[C.checked]);
});

test('script lock is released even if SpreadsheetApp.flush fails', () => {
  const f = fixture(); f.flushFailure = true;
  const data = {...fields, ...defaultActivities};
  assert.equal(f.call('register', 1, data).ok, false);
  f.flushFailure = false;
  assert.equal(f.call('register', 1, data).ok, true);
  assert.equal(f.rows.length, 2);
});

test('PayPal transport handles empty 204, structured errors, and sanitized auth failures', () => {
  const f = fixture(); let apiCode = 204, apiBody = '', authCode = 200, authBody = '{"access_token":"test-token"}';
  f.ctx.UrlFetchApp = {fetch:(url, options) => {
    const auth = url.endsWith('/v1/oauth2/token');
    return {getResponseCode:() => auth ? authCode : apiCode, getContentText:() => auth ? authBody : apiBody};
  }};
  assert.equal(JSON.stringify(f.transport('/order', 'patch', [], null, f.ctx.config())), '{}');
  apiCode = 422; apiBody = '{"details":[{"issue":"ORDER_EXPIRED","description":"private payer data"}]}';
  assert.throws(() => f.transport('/order', 'patch', [], null, f.ctx.config()), e =>
    e.paypalIssues.includes('ORDER_EXPIRED') && !e.message.includes('private payer data'));
  authCode = 401; authBody = '<html>secret</html>';
  assert.throws(() => f.transport('/order', 'get', null, null, f.ctx.config()), /authentication failed/);
});

test('declined funding waits for buyer approval, restarts checkout, and uses a new capture key', () => {
  const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED';
  f.beforeRequest = ({path}) => {
    if (path.endsWith('/capture')) {
      const e = Error('HTTP 422'); e.paypalIssues = ['INSTRUMENT_DECLINED']; throw e;
    }
  };
  const result = f.call('confirmPayment');
  assert.equal(result.ok, true);
  assert.equal(result.retryPayment, true);
  assert.equal(result.paymentIssue, 'INSTRUMENT_DECLINED');
  const declinedKey = f.calls.find(c => c.path.endsWith('/capture')).requestId;
  f.beforeRequest = null;
  f.ctx.recoverPendingPayments();
  assert.equal(f.call('status').retryPayment, true);
  assert.equal(f.count('capture'), 1, 'recovery and refresh must not retry a declined instrument');
  assert.equal(f.create(), 'ORDER1');
  assert.equal(f.call('confirmPayment').paid, true);
  const attempts = f.calls.filter(c => c.path.endsWith('/capture'));
  assert.notEqual(attempts[1].requestId, declinedKey);
  assert.equal(f.orders.size, 1);
  assert.equal(f.row()[C.error], '');
});

test('a restarted capture with a lost response reuses its new key until resolved', () => {
  const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED';
  f.beforeRequest = ({path}) => {
    if (path.endsWith('/capture')) { const e = Error('Declined'); e.paypalIssues = ['INSTRUMENT_DECLINED']; throw e; }
  };
  assert.equal(f.call('confirmPayment').retryPayment, true);
  f.beforeRequest = ({path}) => { if (path.endsWith('/capture')) throw Error('Timeout'); };
  assert.equal(f.call('confirmPayment').ok, false);
  const retryKey = f.calls.filter(c => c.path.endsWith('/capture'))[1].requestId;
  assert.equal(f.call('coordinatorPayment').ok, false);
  assert.equal(f.call('createOrder').ok, false);
  f.beforeRequest = null;
  assert.equal(f.call('confirmPayment').paid, true);
  assert.equal(f.calls.filter(c => c.path.endsWith('/capture'))[2].requestId, retryKey);
});

test('coordinator report is allowed after a definite decline, but never captures', () => {
  const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED';
  f.beforeRequest = ({path}) => {
    if (path.endsWith('/capture')) { const e = Error('Declined'); e.paypalIssues = ['INSTRUMENT_DECLINED']; throw e; }
  };
  f.call('confirmPayment'); f.beforeRequest = null;
  assert.equal(f.call('coordinatorPayment').coordinatorReported, true);
  assert.equal(f.call('confirmPayment').coordinatorReported, true);
  f.ctx.recoverPendingPayments();
  assert.equal(f.count('capture'), 1);
  assert.equal(f.row()[C.status], 'Coordinator');
});

test('terminal declined/failed captures are archived before offering a replacement order', () => {
  for (const status of ['DECLINED','FAILED']) {
    const f = fixture(); f.register(); f.create(); f.complete(f.order());
    f.order().purchase_units[0].payments.captures[0].status = status;
    assert.equal(f.call('status').retryPayment, true);
    assert.equal(f.row()[C.status], 'Pending');
    f.ctx.recoverPendingPayments();
    assert.equal(f.count('capture'), 0);
    assert.equal(f.create(), 'ORDER2');
    assert.equal(f.row()[C.history], 'ORDER1');
    f.order().status = 'APPROVED';
    assert.equal(f.call('confirmPayment').paid, true);
    assert.equal(f.row()[C.capture], 'CAPTUREORDER2');
  }
});

test('pending, refunded, mixed and unrecognized capture outcomes cannot open another order', () => {
  for (const status of ['PENDING','REFUNDED','PARTIALLY_REFUNDED','UNKNOWN']) {
    const f = fixture(); f.register(); f.create(); f.complete(f.order());
    f.order().purchase_units[0].payments.captures[0].status = status;
    assert.equal(f.call('createOrder').ok, false);
    assert.equal(f.orders.size, 1);
  }
  const f = fixture(); f.register(); f.create(); f.complete(f.order());
  f.order().purchase_units[0].payments.captures.push({id:'CAPTURE2',status:'FAILED'});
  assert.equal(f.call('createOrder').ok, false);
  assert.equal(f.orders.size, 1);
});

test('unknown capture errors stay unresolved and legacy attempt markers remain compatible', () => {
  const f = fixture(); f.register(); f.create(); f.order().status = 'APPROVED';
  f.beforeRequest = ({path}) => {
    if (path.endsWith('/capture')) { const e = Error('HTTP 422'); e.paypalIssues = ['UNKNOWN_ISSUE']; throw e; }
  };
  assert.equal(f.call('confirmPayment').ok, false);
  assert.equal(f.call('createOrder').ok, false);
  assert.equal(f.call('coordinatorPayment').ok, false);
  f.beforeRequest = null;
  f.row()[C.requested] = 'ORDER1';
  assert.equal(f.call('confirmPayment').paid, true);
  assert.equal(f.calls.filter(c => c.path.endsWith('/capture')).at(-1).requestId, 'capture-' + f.row()[C.id]);
});

test('payment updates preserve extra Notes and formula columns', () => {
  const f = fixture(); f.register(); f.create();
  f.sheet.insertColumnsAfter(f.sheet.getMaxColumns(), 2);
  f.rows[0][30] = 'Notes'; f.rows[0][31] = 'Organizer formula';
  f.row()[30] = 'Bus seat requested'; f.row()[31] = '=A2';
  f.order().status = 'APPROVED';
  assert.equal(f.call('confirmPayment').paid, true);
  assert.equal(f.row()[30], 'Bus seat requested');
  assert.equal(f.row()[31], '=A2');
  assert.equal(f.call('status').paid, true);
});

test('fixed sheet identity survives tab reordering and cannot reopen a paid checkout', () => {
  const f = fixture(); f.register(); f.create(); f.complete(f.order()); f.call('confirmPayment');
  const registrationId = f.row()[C.id];
  const blank = fixture(7);
  f.sheets.unshift(blank.sheet);
  assert.equal(f.call('status').paid, true);
  assert.equal(f.call('register', 1, fields).registrationId, registrationId);
  assert.equal(f.call('createOrder').paid, true);
  assert.equal(f.orders.size, 1);
  assert.equal(blank.rows.length, 0);
  assert.equal(f.properties.REGISTRATION_TAB_sheet, '0');
});

test('upgrade discovers the existing registration header even when another tab is first', () => {
  const f = fixture(); f.register();
  const id = f.row()[C.id]; delete f.properties.REGISTRATION_TAB_sheet;
  f.rows.forEach(row => row.splice(23));
  const blank = fixture(7); f.sheets.unshift(blank.sheet);
  assert.equal(f.call('status').registrationId, id);
  assert.equal(blank.rows.length, 0);
  assert.equal(f.rows[0].length, 30);
  assert.equal(f.properties.REGISTRATION_TAB_sheet, '0');
});

test('explicit Sheet1 tab ID 0 keeps registrations and retries on the existing tab', () => {
  const target = fixture(0);
  target.register();
  const original = clone(target.row());
  target.rows[0][13] = 'Outdoor Sports';
  delete target.properties.REGISTRATION_TAB_sheet;
  target.properties.REGISTRATION_SHEET_ID = '0';
  const other = fixture(7);
  other.register();
  const otherRows = clone(other.rows);
  target.sheets = [other.sheet, target.sheet];

  const registration = {...fields, ...defaultActivities};
  const save = target.call('register', 2, registration);
  assert.equal(save.ok, true);
  assert.equal(target.call('register', 2, registration).registrationId, save.registrationId);
  assert.equal(target.row(2)[13], 'Retreat Activities 1: Archery | Retreat Activities 2: Chess');
  assert.equal(target.rows.length, 3);
  assert.equal(target.properties.REGISTRATION_TAB_sheet, '0');
  assert.deepEqual(clone(target.row()), original);
  assert.deepEqual(clone(other.rows), otherRows);

  target.properties.REGISTRATION_TAB_sheet = '7';
  const targetRows = clone(target.rows);
  assert.match(target.call('register', 3, registration).error, /differs from the saved tab/);
  assert.deepEqual(clone(target.rows), targetRows);
  assert.deepEqual(clone(other.rows), otherRows);
});

test('missing or ambiguous registration tabs fail without creating replacement records', () => {
  const f = fixture(); f.register(); const blank = fixture(7);
  f.sheets = [blank.sheet];
  assert.equal(f.call('status').ok, false);
  assert.equal(f.call('register', 1, fields).ok, false);
  assert.equal(blank.rows.length, 0);
  const g = fixture(7); g.register();
  f.sheets = [g.sheet, f.sheet]; delete f.properties.REGISTRATION_TAB_sheet;
  assert.match(f.call('status').error, /ambiguous/);
  f.properties.REGISTRATION_SHEET_ID = '0';
  assert.equal(f.call('status').registrationId, f.row()[C.id]);
});

test('corrected details update the same pending record before any checkout starts', () => {
  const f = fixture(); f.register(1, {email:'typo@example.com'});
  const id = f.row()[C.id];
  const result = f.call('register', 1, {...fields, email:'correct@example.com'});
  assert.equal(result.ok, true);
  assert.equal(result.registrationId, id);
  assert.equal(f.row()[3], 'correct@example.com');
  assert.equal(f.rows.length, 2);
  f.create();
  assert.equal(f.calls.find(c => c.method === 'post').body.payer.email_address, 'correct@example.com');
});

test('changed details are explicitly rejected once checkout, coordinator reporting, or payment starts', () => {
  for (const stage of ['order','creating','coordinator','zelle','paid','busy']) {
    const f = fixture();
    const data = stage === 'zelle' ? {...fields, activity:'Archery'} : fields;
    f.register(1, data);
    if (stage === 'order' || stage === 'paid') f.create();
    if (stage === 'paid') { f.complete(f.order()); f.call('confirmPayment'); }
    if (stage === 'coordinator') f.call('coordinatorPayment');
    if (stage === 'zelle') f.call('selectZelle');
    if (stage === 'creating') f.row()[C.key] = 'pending-create';
    if (stage === 'busy') { f.row()[C.lease] = 'active'; f.row()[C.until] = Date.now() + 600000; }
    const result = f.call('register', 1, {...data, email:'different@example.com'});
    assert.equal(result.ok, false, stage);
    assert.match(result.error, /details differ/);
    assert.equal(f.row()[3], fields.email);
    assert.equal(f.call('register', 1, data).ok, true);
  }
});

test('sheet escaping does not make an unchanged registration look like an edit', () => {
  const f = fixture(); f.register(1, {firstName:'=Name'}); f.create();
  f.row()[1] = '=Name'; f.row()[4] = fields.phone; // Sheets returns unescaped text.
  assert.equal(f.call('register', 1, {...fields, firstName:'=Name'}).ok, true);
});

test('phone formatting caps local numbers at ten digits and accepts a US country code', () => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(html.slice(html.indexOf('function formatPhone('), html.indexOf("document.getElementById('phone').addEventListener")), ctx);
  for (const value of ['2125551234', '(212) 555-1234', '+1 (212) 555-1234', '12125551234', '212555123456', '+1 212555123456', '2125551234 ext 5']) {
    assert.equal(ctx.formatPhone(value), '(212) 555-1234');
  }
  assert.equal(ctx.formatPhone('abc'), '');
  assert.equal(ctx.formatPhone(''), '');
});

test('existing registration checkout still uses its server-owned quoted price', () => {
  const f=fixture(); const state=f.register();
  assert.equal(state.registrationAmount, '225.00'); assert.equal(state.checkoutAmount, '204.47');
  assert.equal(state.paymentVersion, 3); assert.equal(state.zelleOnly, false);
  assert.equal(state.zelleRecipient, 'giving@mfmnewyork.org');
  const order=f.call('createOrder',1,{amount:'0.01', checkoutAmount:'200.00', processingFee:0});
  assert.equal(order.checkoutAmount,'204.47');
  assert.equal(f.order().purchase_units[0].amount.value,'204.47');
  const saved=JSON.parse(f.row()[C.context]); assert.equal(saved.amount,'204.47'); assert.equal(saved.currency,'USD');
  assert.equal(saved.version, 2);
});

test('new registrations keep their $225 Zelle quote through retries with no PayPal setup', () => {
  const f = fixture();
  for (const key of Object.keys(f.properties).filter(key => key.startsWith('PAYPAL_'))) delete f.properties[key];
  const data = {...fields, ...defaultActivities, amount:'0.01', zelleOnly:false};
  const saved = f.call('register', 1, data);
  assert.equal(saved.ok, true);
  assert.equal(saved.paymentVersion, 3);
  assert.equal(saved.registrationAmount, '225.00');
  assert.equal(saved.checkoutAmount, null);
  assert.equal(saved.zelleOnly, true);
  assert.equal(f.call('register', 1, {...data, paymentVersion:2, activities1:['Not Interested']}).ok, false);
  assert.equal(f.row()[13], 'Retreat Activities 1: Archery | Retreat Activities 2: Chess');
  assert.match(f.publicCall('createOrder').error, /accepted through Zelle/);
  assert.match(f.publicCall('coordinatorPayment').error, /accepted through Zelle/);
  for (const action of ['selectZelle','status','zellePayment','status']) {
    const state = f.call(action);
    assert.equal(state.ok, true);
    assert.equal(state.registrationAmount, '225.00');
    assert.equal(state.checkoutAmount, null);
    assert.equal(state.zelleSelected, true);
    assert.equal(state.paid, false);
    assert.equal(state.zelleRecipient, 'giving@mfmnewyork.org');
    assert.equal(state.zelleScreenshotPhone, '347-636-1866');
  }
  assert.equal(f.row()[C.status], 'Zelle');
  f.ctx.recoverPendingPayments();
  assert.equal(f.calls.length, 0);
  assert.equal(f.orders.size, 0);
});

test('previously selected Zelle keeps its $200 quote and new payment actions use only $225 Zelle', () => {
  const f = fixture(); f.register(); f.register(2); f.register(3);
  f.row()[C.status] = 'Zelle Pending';
  assert.equal(f.call('status').registrationAmount, '200.00');
  assert.equal(f.call('zellePayment').registrationAmount, '200.00');
  assert.match(f.publicCall('createOrder', 2).error, /accepted through Zelle/);
  assert.match(f.publicCall('coordinatorPayment', 2).error, /accepted through Zelle/);
  assert.equal(f.call('selectZelle', 2).registrationAmount, '225.00');
  assert.equal(f.call('zellePayment', 2).registrationAmount, '225.00');
  f.create(3);
  assert.match(f.publicCall('createOrder', 3).error, /accepted through Zelle/);
  assert.equal(f.call('selectZelle', 3).registrationAmount, '225.00');
  assert.equal(f.call('status', 3).registrationAmount, '225.00');
  assert.equal(f.call('status', 3).checkoutAmount, '204.47', 'keep the historical PayPal quote for reconciliation');
});

test('a legacy individual must confirm the screenshot before reporting a Zelle payment', () => {
  const f = fixture(); f.register(); f.call('selectZelle');
  for (const screenshotSent of [undefined, null, false, 'true']) {
    const result = f.publicCall('zellePayment', 1, {screenshotSent});
    assert.equal(result.ok, false);
    assert.match(result.error, /confirm.+screenshot/i);
    assert.equal(f.row()[C.status], 'Zelle Pending');
  }
  assert.equal(f.publicCall('zellePayment', 1, {screenshotSent:true}).zelleReported, true);
  assert.equal(f.publicCall('status').zelleReported, true);
});

test('older browser versions cannot start checkout at an undisclosed higher price', () => {
  for (const paymentVersion of [undefined,1,2,'3',null]) {
    const f=fixture(); f.register();
    for (const action of ['createOrder','selectZelle','zellePayment']) {
      assert.match(f.call(action,1,{paymentVersion}).error,/refresh this page/);
    }
    assert.equal(f.calls.length,0); assert.equal(f.row()[C.status],'Pending');
  }
});

test('new checkout rejects a capture that omits the processing fee', () => {
  const f=fixture(); f.register(); f.create(); f.complete(f.order());
  f.order().purchase_units[0].payments.captures[0].amount.value='200.00';
  assert.equal(f.call('confirmPayment').ok,false); assert.equal(f.row()[C.status],'Pending');
});

test('legacy $200 orders remain verifiable with or without their original context', () => {
  for (const savedContext of ['', 'sandbox:merchant:client']) {
    const f=fixture(); f.register(); f.create();
    f.row()[C.context]=savedContext;
    f.order().purchase_units[0].amount.value='200.00';
    assert.equal(f.call('status').checkoutAmount,'200.00');
    f.order().status='APPROVED';
    const state=f.call('confirmPayment');
    assert.equal(state.paid,true,JSON.stringify(state)); assert.equal(state.paidAmount,'200.00');
    assert.equal(f.count('capture'),1);
  }
});

test('replacement legacy orders retain their $200 quote, including authentication failure', () => {
  for (const savedContext of ['', 'sandbox:merchant:client']) {
    const f=fixture(); f.register(); f.create();
    f.row()[C.context]=savedContext; f.order().purchase_units[0].amount.value='200.00'; f.order().status='VOIDED';
    f.beforeRequest=({method})=>{if(method==='post'){const e=Error('Authentication failed'); e.requestNotSent=true;throw e;}};
    assert.equal(f.call('createOrder').ok,false);
    assert.equal(f.call('status').checkoutAmount,'200.00');
    f.beforeRequest=null; f.create();
    assert.equal(f.order().purchase_units[0].amount.value,'200.00');
    f.order().status='APPROVED'; assert.equal(f.call('confirmPayment').paid,true);
  }
});

test('lost legacy creation responses recover the same $200 order', () => {
  const f=fixture(); f.register(); f.create();
  f.order().purchase_units[0].amount.value='200.00'; f.row()[C.context]='sandbox:merchant:client';
  f.row()[C.order]='';
  assert.equal(f.create(),'ORDER1'); assert.equal(f.orders.size,1);
  assert.equal(f.call('status').checkoutAmount,'200.00');
});

test('invalid saved price contexts fail closed without creating or capturing payments', () => {
  for(const saved of ['{bad',JSON.stringify({version:2,account:'sandbox:merchant:client',amount:'1.00',currency:'USD'}),
    JSON.stringify({version:2,account:'sandbox:merchant:client',amount:'204.47',currency:'EUR'})]) {
    const f=fixture();f.register();f.row()[C.context]=saved;
    assert.equal(f.call('createOrder').ok,false); assert.equal(f.calls.length,0);
  }
});

test('choosing and reporting Zelle are idempotent and never claim verified payment', () => {
  const f=fixture();f.register();
  assert.equal(f.call('zellePayment').ok,false);
  for(let i=0;i<2;i++) {
    const selected=f.call('selectZelle'); assert.equal(selected.zelleSelected,true);assert.equal(selected.paid,false);
    assert.equal(selected.zelleReported,false);assert.equal(f.row()[C.status],'Zelle Pending');
  }
  for(let i=0;i<2;i++) {
    const reported=f.call('zellePayment');assert.equal(reported.zelleReported,true);assert.equal(reported.paid,false);
    assert.equal(f.row()[C.status],'Zelle');
  }
  assert.equal(f.call('status').zelleReported,true);assert.equal(f.calls.length,0);
  assert.equal(f.row()[17],'');assert.equal(f.row()[C.capture],'');
});

test('Zelle closes an approved online order before transfer instructions and prevents recovery charges', () => {
  const f=fixture();f.register();f.create();f.order().status='APPROVED';
  assert.equal(f.call('selectZelle').zelleSelected,true);
  assert.equal(f.call('createOrder').ok,false);
  assert.equal(f.call('confirmPayment').zelleSelected,true);
  f.ctx.recoverPendingPayments();
  assert.equal(f.count('capture'),0);assert.equal(f.row()[C.status],'Zelle Pending');
  assert.equal(f.call('zellePayment').zelleReported,true);
  f.ctx.recoverPendingPayments();assert.equal(f.count('capture'),0);
});

test('Zelle cannot replace an in-flight or unresolved online payment', () => {
  for(const stage of ['pendingCapture','captureUnknown','createUnknown']) {
    const f=fixture();f.register();
    if(stage==='createUnknown') f.row()[C.key]='unresolved';
    else {
      f.create();f.order().status='APPROVED';
      if(stage==='pendingCapture') f.order().purchase_units[0].payments={captures:[{status:'PENDING'}]};
      else f.row()[C.requested]=new Date().toISOString();
    }
    assert.equal(f.call('selectZelle').ok,false,stage);assert.equal(f.row()[C.status],'Pending');
    assert.equal(f.count('capture'),0);
  }
});

test('Zelle cannot race a capture or downgrade a completed online payment', () => {
  const f=fixture();f.register();f.create();f.order().status='APPROVED';
  f.beforeRequest=({path})=>{if(path.endsWith('/capture'))assert.equal(f.call('selectZelle').ok,false);};
  assert.equal(f.call('confirmPayment').paid,true);
  assert.equal(f.call('selectZelle').paid,true);assert.equal(f.call('zellePayment').paid,true);
  const g=fixture();g.register();g.create();g.complete(g.order());
  assert.equal(g.call('selectZelle').paid,true);assert.equal(g.row()[C.status],'Paid');assert.equal(g.count('capture'),0);
});

test('offline reports cannot change each other and manual receipt confirmation stays Paid', () => {
  const f=fixture();f.register();f.call('selectZelle');f.call('zellePayment');
  assert.equal(f.publicCall('coordinatorPayment').ok,false);assert.equal(f.row()[C.status],'Zelle');
  f.row()[C.status]='Paid';f.row()[17]='225.00';
  for(const action of ['status','selectZelle','zellePayment','createOrder','confirmPayment'])assert.equal(f.call(action).paid,true);
  assert.equal(f.calls.length,0);
  const g=fixture();g.register();g.call('coordinatorPayment');
  assert.equal(g.call('selectZelle').coordinatorReported,true);assert.equal(g.call('zellePayment').ok,false);
  assert.equal(g.row()[C.status],'Coordinator');
});

test('direct visits start fresh; only a matching continuation link restores a tab-local registration', () => {
  const storage = new Map([['mfm-registration-token', token(99)], ['mfm-registration-saved','yes']]);
  const sessionSource = html.slice(html.indexOf('let activeRegistration = null;'), html.indexOf('async function api('));
  function page(href, data = storage) {
    const location = {href};
    const ctx = {URL, location, crypto:crypto.webcrypto, Uint8Array,
      sessionStorage:{getItem:key => data.get(key) ?? null, setItem:(key,value) => data.set(key,value)},
      history:{replaceState:(_state,_title,url) => {location.href = url;}}};
    vm.createContext(ctx);vm.runInContext(sessionSource,ctx);
    return ctx;
  }
  const first=page('https://mfm-registration.test/?source=church#top');
  assert.equal(first.loadRegistrationSession(),false,'legacy saved flags must not reopen a submission');
  const firstToken=first.registrationToken();
  const firstURL=first.location.href;
  const firstID=new URL(firstURL).searchParams.get('registration');
  assert.match(firstID,/^[a-f0-9]{32}$/);assert.match(firstToken,/^[a-f0-9]{64}$/);
  assert.equal(storage.get('mfm-registration:'+firstID),firstToken);
  assert(!firstURL.includes(firstToken),'the URL must never contain a bearer token');
  assert.equal(new URL(firstURL).searchParams.get('source'),'church');
  assert.equal(new URL(firstURL).hash,'#top');
  assert.equal(first.registrationToken(),firstToken,'retry must use the same registration');
  const reload=page(firstURL);
  assert.equal(reload.loadRegistrationSession(),true);assert.equal(reload.registrationToken(),firstToken);
  const direct=page('https://mfm-registration.test/');
  assert.equal(direct.loadRegistrationSession(),false);
  const secondToken=direct.registrationToken();assert.notEqual(secondToken,firstToken);
  assert.equal(first.registrationToken(),firstToken,'an older page keeps its own token after another submission');
  const back=page(firstURL);
  assert.equal(back.loadRegistrationSession(),true);assert.equal(back.registrationToken(),firstToken);
  const shared=page(firstURL,new Map());
  assert.equal(shared.loadRegistrationSession(),false);
  assert.equal(new URL(shared.location.href).searchParams.has('registration'),false);
  const invalid=page('https://mfm-registration.test/?registration=invalid&source=church');
  assert.equal(invalid.loadRegistrationSession(),false);
  assert.equal(invalid.location.href,'https://mfm-registration.test/?source=church');
  storage.set('mfm-registration:'+firstID,'invalid');
  assert.equal(page(firstURL).loadRegistrationSession(),false);
});

async function frontendTests() {
  for (const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
    if (match[1].trim()) new vm.Script(match[1]);
  }
  assert(!html.includes("mode: 'no-cors'"));
  assert(!html.includes('www.paypal.com/sdk/js'));
  const activityInputs = [...html.matchAll(/<label class="activities-choice" for="([\w-]+)">\s*<input type="radio" name="(activities[12])" required id="([\w-]+)" value="([^"]+)"\s*\/>/g)];
  for (const [,label,,id] of activityInputs) assert.equal(label, id);
  assert.equal(new Set(activityInputs.map(([, , ,id]) => id)).size, activityInputs.length);
  for (const [group, options] of Object.entries(activityOptions)) {
    assert.deepEqual(activityInputs.filter(([, ,name]) => name===group).map(([, , , ,value]) => value), options);
    assert.match(html, new RegExp(group+":\\s*selectedActivities\\('"+group+"'\\)"));
  }
  assert.match(html, /href="https:\/\/www\.instagram\.com\/mfmmegaregion1_youth\/"/);
  const fresh = {registrationId:'REG1', paid:false, paymentVersion:3, registrationAmount:'225.00',
    zelleRecipient:'giving@mfmnewyork.org', zelleScreenshotPhone:'347-636-1866'};
  function ui(response, initial={}) {
    const nodes = {}, all = [], actions = [], payloads = [], copied = [];
    function element(tag) {
      const el = {tag, style:{}, textContent:'', children:[], setAttribute:() => {},
        appendChild(child) { this.children.push(child); }, replaceChildren() { this.children = []; },
        querySelector:selector => nodes[selector] ||= element()};
      all.push(el);
      return el;
    }
    const state = {...fresh, ...initial};
    const ctx = {PAYMENT_VERSION:3, EVENT_PRICE:'225.00', MAX_PARTICIPANTS:10,
      document:{getElementById:id => nodes[id] ||= element(), createElement:element},
      navigator:{clipboard:{writeText:async value => copied.push(value)}},
      api:async payload => { actions.push(payload.action); payloads.push(clone(payload)); return {...state, ...response(payload.action)}; }};
    vm.createContext(ctx);
    vm.runInContext(html.slice(html.indexOf('function showSuccessAndPay('), html.indexOf('if (loadRegistrationSession())')), ctx);
    const ready = ctx.showSuccessAndPay(state);
    return {ready, nodes, actions, payloads, copied, find:text=>all.find(el=>el.textContent===text),
      findId:id=>all.find(el=>el.id===id),
      instructions:all.find(el=>el.tag==='section')};
  }
  const modern = ui(action => ({zelleSelected:true, zelleReported:action==='zellePayment'}));
  assert.equal(modern.find('PayPal or debit / credit card'), undefined);
  assert.equal(modern.find('I have paid my youth coordinator'), undefined);
  assert.equal(modern.find('Pay with Zelle'), undefined, 'the instructions do not need a button click');
  assert.equal(modern.find(fresh.zelleRecipient), undefined, 'show addresses only after confirming Zelle selection');
  assert.equal(modern.instructions.hidden, true);
  assert.deepEqual(modern.actions, ['selectZelle']);
  await modern.ready;
  assert.equal(modern.nodes.h2.textContent, 'Complete your Zelle payment');
  assert.equal(modern.instructions.hidden, false);
  const checklist = modern.instructions.children.find(el=>el.tag==='ol');
  assert.equal(checklist.children.length, 2);
  assert.equal(checklist.children[0].children[0].textContent, 'Send $225.00 with Zelle in your bank’s app to ');
  assert.equal(checklist.children[1].children[0].textContent, 'Screenshot required');
  assert.equal(checklist.children[1].children[1].textContent, 'Text a screenshot of your completed Zelle payment to ');
  assert(modern.find(fresh.zelleRecipient));
  assert.equal(modern.find(fresh.zelleScreenshotPhone).href, 'sms:+13476361866');
  const report = modern.find('I paid and texted the screenshot');
  assert.equal(modern.instructions.children.at(-1), report);
  assert.equal(report.disabled, true);
  await report.onclick();
  assert.deepEqual(modern.actions, ['selectZelle']);
  const screenshot = modern.findId('zelle-screenshot-sent');
  assert.equal(screenshot.type, 'checkbox');
  assert.equal(screenshot.required, true);
  assert(modern.find('I texted the Zelle payment screenshot'));
  screenshot.checked = true;
  screenshot.onchange();
  assert.equal(report.disabled, false);
  await report.onclick();
  assert.equal(modern.nodes.h2.textContent, 'Zelle payment reported');
  assert.match(modern.nodes.p.textContent, /pending while the church verifies receipt/);
  assert.deepEqual(modern.actions, ['selectZelle','zellePayment']);
  assert.deepEqual(modern.payloads[1], {action:'zellePayment', screenshotSent:true});
  const familyState = {registrationId:'MFM-A1B2C3', familyPaymentCode:'MFM-A1B2C3', participants:['One Camper','Two Camper'],
    registrationAmount:'450.00', zelleSelected:true};
  const family = ui(action => ({zelleReported:action==='zellePayment'}), familyState);
  assert(family.find('Family payment code: MFM-A1B2C3'));
  assert(family.find('One Camper'));
  assert(family.find('Two Camper'));
  const familySteps = family.instructions.children.find(el=>el.tag==='ol');
  assert.equal(familySteps.children.length, 3);
  const [memoStep, transferStep, screenshotStep] = familySteps.children;
  const textOf = el => el.textContent + el.children.map(textOf).join('');
  assert.equal(memoStep.className, 'zelle-memo');
  const memoInstructions = memoStep.children.find(el=>el.tag==='p');
  assert.equal(textOf(memoInstructions), 'Enter MFM-A1B2C3 in the Zelle memo.');
  const copyMemo = memoStep.children.find(el=>el.tag==='button');
  assert.equal(copyMemo.textContent, 'Copy Zelle memo');
  assert.equal(textOf(transferStep),
    'Send $450.00 with Zelle in your bank’s app to giving@mfmnewyork.org. Add the code from step 1 to your bank app’s Zelle memo before sending.');
  const screenshotInstructions = screenshotStep.children.find(el=>el.tag==='p');
  for (const paragraph of [memoInstructions, screenshotInstructions]) {
    const reference = paragraph.children.find(el=>el.className==='zelle-reference');
    assert.equal(reference.tag, 'strong');
    assert.equal(reference.textContent, familyState.familyPaymentCode);
  }
  assert.equal(textOf(screenshotInstructions),
    'Text a screenshot of your completed Zelle payment to 347-636-1866. Include MFM-A1B2C3 in your text so we can match your payment.');
  const referenceStyle = html.match(/\.zelle-reference\s*\{([^}]+)\}/)?.[1] || '';
  assert.match(referenceStyle, /font-size:\s*1\.35em\s*;/);
  assert.match(referenceStyle, /font-weight:\s*700\s*;/);
  assert.match(referenceStyle, /text-decoration:\s*underline\s*;/);
  assert(family.find('One screenshot of the combined payment covers everyone listed above.'));
  await copyMemo.onclick();
  assert.deepEqual(family.copied, ['MFM-A1B2C3']);
  assert.deepEqual(family.actions, [], 'saved families already have transfer instructions');
  const shortQuote = ui(() => ({}), {...familyState, registrationAmount:'225.00'});
  assert.equal(shortQuote.instructions, undefined, 'a combined transfer must match the full family total');
  const underReview = ui(() => ({}), {...familyState, familyPaymentUnderReview:true});
  const [reviewMemo, reviewTransfer, reviewScreenshot] = underReview.instructions.children.find(el=>el.tag==='ol').children;
  assert.equal(reviewMemo.hidden, true);
  assert.equal(reviewTransfer.hidden, true);
  assert.notEqual(reviewScreenshot.hidden, true);
  assert.equal(underReview.instructions.hidden, false);
  const paid = ui(() => ({}), {paid:true, paidAmount:'204.47', registrationAmount:'200.00'});
  assert.equal(paid.nodes.h2.textContent, 'Registration confirmed');
  assert.match(paid.nodes['payment-container'].children[0].textContent, /Payment verified: \$204.47/);
  const coordinator = ui(() => ({}), {coordinatorReported:true, registrationAmount:'200.00'});
  assert.equal(coordinator.nodes.h2.textContent, 'Awaiting coordinator verification');
  const processing = ui(() => ({}), {paymentProcessing:true});
  assert.equal(processing.nodes.h2.textContent, 'Payment processing');
  assert.equal(processing.instructions.hidden, true);
  assert.deepEqual(processing.actions, []);
  const stale = ui(() => ({}), {paymentVersion:2});
  assert.match(stale.nodes['payment-container'].children[0].textContent, /Payments are temporarily unavailable/);
  assert.equal(stale.instructions, undefined);
  assert.deepEqual(stale.actions, []);
  const mismatch = ui(() => ({zelleSelected:true, zelleScreenshotPhone:'212-555-5555'}));
  await mismatch.ready;
  assert.equal(mismatch.find(fresh.zelleRecipient), undefined);
  assert.equal(mismatch.find('Retry loading payment instructions').hidden, true);
  assert.match(mismatch.nodes['payment-container'].children[0].textContent, /payment instructions have changed/);
  let firstAttempt = true;
  const retry = ui(() => {
    if (firstAttempt) { firstAttempt=false; throw Error('Lost response'); }
    return {zelleSelected:true};
  });
  await retry.ready;
  const retryButton = retry.find('Retry loading payment instructions');
  assert.equal(retry.instructions.hidden, true);
  assert.equal(retryButton.hidden, false);
  await retryButton.onclick();
  assert.equal(retry.instructions.hidden, false);
  assert.equal(retryButton.hidden, true);
  assert.deepEqual(retry.actions, ['selectZelle','selectZelle']);
  passed++;
  console.log('PASS frontend syntax, required activity sections, Instagram link, Zelle screenshot and payment state guards');
}
frontendTests().then(() => console.log('\n' + passed + ' regression groups passed (including all required-field permutations).'))
  .catch(error => { console.error(error); process.exitCode = 1; });
