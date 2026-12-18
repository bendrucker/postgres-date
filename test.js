'use strict'

const test = require('tape')
const parse = require('./')

test('date parser', function (t) {
  t.equal(parse('garbage'), null)

  t.equal(
    parse('2010-12-11 09:09:04').toString(),
    new Date('2010-12-11 09:09:04').toString()
  )

  t.equal(
    parse('2011-12-11 09:09:04 BC').toString(),
    new Date('-002010-12-11T09:09:04').toString()
  )

  t.equal(
    parse('0001-12-11 09:09:04 BC').toString(),
    new Date('0000-12-11T09:09:04').toString()
  )

  t.equal(
    parse('0001-12-11 BC').getFullYear(),
    0
  )

  t.equal(
    parse('0013-06-01').getFullYear(),
    13
  )

  t.equal(
    parse('1800-06-01').getFullYear(),
    1800
  )

  function ms (string) {
    const base = '2010-01-01 01:01:01'
    return parse(base + string).getMilliseconds()
  }
  t.equal(ms('.1'), 100)
  t.equal(ms('.01'), 10)
  t.equal(ms('.74'), 740)

  function iso (string) {
    return parse(string).toISOString()
  }

  t.equal(
    iso('2010-12-11 09:09:04.1'),
    new Date(2010, 11, 11, 9, 9, 4, 100).toISOString(),
    'no timezones'
  )

  t.equal(
    iso('2011-01-23 22:15:51.280843-06'),
    '2011-01-24T04:15:51.280Z',
    'huge ms value'
  )

  t.equal(
    iso('2011-01-23 22:15:51Z'),
    '2011-01-23T22:15:51.000Z',
    'zulu time offset'
  )

  t.equal(
    iso('2011-01-23 10:15:51-04'),
    '2011-01-23T14:15:51.000Z',
    'negative hour offset'
  )

  t.equal(
    iso('2011-01-23 10:15:51+06:10'),
    '2011-01-23T04:05:51.000Z',
    'positive HH:mm offset'
  )

  t.equal(
    iso('2011-01-23 10:15:51-06:10'),
    '2011-01-23T16:25:51.000Z',
    'negative HH:mm offset'
  )

  t.equal(
    iso('0005-02-03 10:53:28+01:53:28'),
    '0005-02-03T09:00:00.000Z',
    'positive HH:mm:ss offset'
  )

  t.equal(
    iso('0005-02-03 09:58:45-02:01:15'),
    '0005-02-03T12:00:00.000Z',
    'negative HH:mm:ss offset'
  )

  t.equal(
    iso('0076-01-01 01:30:15+12'),
    '0075-12-31T13:30:15.000Z',
    '0 to 99 year boundary'
  )

  t.equal(
    iso('0001-02-29 12:00:00+00 BC'),
    '0000-02-29T12:00:00.000Z',
    'leap day in 1 BC with offset'
  )

  const leapDay = parse('0001-02-29 12:00:00 BC')
  t.deepEqual(
    [leapDay.getFullYear(), leapDay.getMonth(), leapDay.getDate(), leapDay.getHours()],
    [0, 1, 29, 12],
    'leap day in 1 BC without offset'
  )

  t.equal(parse('infinity'), Infinity)
  t.equal(parse('-infinity'), -Infinity)

  t.end()
})

test('local times in years 0-99 ignore DST transitions in 1900-1999', function (t) {
  function fields (date) {
    return [date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes()]
  }

  withTimeZone('America/New_York', () => {
    // 1976-04-25 02:30 did not exist in New York, but 0076-04-25 02:30 did
    t.deepEqual(fields(parse('0076-04-25 02:30:00')), [76, 3, 25, 2, 30], 'hour inside a 19xx DST gap')
  })

  withTimeZone('Pacific/Kwajalein', () => {
    // Kwajalein skipped 1993-08-21 when it moved across the date line
    t.deepEqual(fields(parse('0093-08-21 12:00:00')), [93, 7, 21, 12, 0], 'day skipped in 19xx')
  })

  t.end()
})

function withTimeZone (timeZone, fn) {
  const original = process.env.TZ
  process.env.TZ = timeZone
  try {
    fn()
  } finally {
    if (original === undefined) {
      delete process.env.TZ
    } else {
      process.env.TZ = original
    }
  }
}
