import test from 'tape'
import * as hegel from '@hegeldev/hegel'
import * as gs from '@hegeldev/hegel/generators'
import parse from './index.js'

// Values are drawn as fields, rendered the way Postgres prints them with DateStyle=ISO,
// and checked against an expected time computed from the same fields.

const MAX_TIME = 8.64e15 // largest time a Date can hold, in ms

const pad = (n, width) => String(n).padStart(width, '0')
const isLeapYear = (y) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)
const daysInMonth = (y, m) => [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]

// days since 1970-01-01 in the proleptic Gregorian calendar (Howard Hinnant's days_from_civil)
function daysFromCivil (y, m, d) {
  y -= m <= 2 ? 1 : 0
  const era = Math.floor(y / 400)
  const yoe = y - era * 400
  const doy = Math.floor((153 * ((m + 9) % 12) + 2) / 5) + d - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146097 + doe - 719468
}

// `year` is astronomical: 0 is 1 BC. `offset` is in seconds east of UTC.
function render ({ year, month, day, hour, minute, second, micro, offset }) {
  let s = `${pad(year > 0 ? year : 1 - year, 4)}-${pad(month, 2)}-${pad(day, 2)}`
  if (hour !== undefined) {
    s += ` ${pad(hour, 2)}:${pad(minute, 2)}:${pad(second, 2)}`
    if (micro) s += '.' + pad(micro, 6).replace(/0+$/, '')
  }
  if (offset !== undefined) {
    const abs = Math.abs(offset)
    const minutes = Math.floor(abs / 60) % 60
    const seconds = abs % 60
    s += (offset < 0 ? '-' : '+') + pad(Math.floor(abs / 3600), 2)
    if (minutes || seconds) s += ':' + pad(minutes, 2)
    if (seconds) s += ':' + pad(seconds, 2)
  }
  if (year <= 0) s += ' BC'
  return s
}

function utcTime ({ year, month, day, hour, minute, second, micro }) {
  return daysFromCivil(year, month, day) * 86400000 +
    (hour * 3600 + minute * 60 + second) * 1000 +
    Math.floor(micro / 1000)
}

// The Date for these local wall-clock fields, built through Date's ISO string parser
function localDate ({ year, month, day, hour = 0, minute = 0, second = 0, micro = 0 }) {
  const y = year >= 0 && year <= 9999 ? pad(year, 4) : (year < 0 ? '-' : '+') + pad(Math.abs(year), 6)
  return new Date(`${y}-${pad(month, 2)}-${pad(day, 2)}T${pad(hour, 2)}:${pad(minute, 2)}:${pad(second, 2)}.${pad(Math.floor(micro / 1000), 3)}`)
}

function withTimeZone (timeZone, fn) {
  const original = process.env.TZ
  process.env.TZ = timeZone
  try {
    return fn()
  } finally {
    if (original === undefined) {
      delete process.env.TZ
    } else {
      process.env.TZ = original
    }
  }
}

// Postgres timestamps run from 4713 BC to 294276 AD, dates to 5874897 AD
function years (max) {
  return gs.oneOf(
    gs.integers({ minValue: -4712, maxValue: max }),
    gs.integers({ minValue: -200, maxValue: 200 }),
    gs.integers({ minValue: 1800, maxValue: 2100 }),
    gs.integers({ minValue: 275000, maxValue: Math.min(max, 276000) }),
    gs.sampledFrom([-100, -99, -1, 0, 1, 99, 100, 9999, 10000, 275760])
  )
}

function dateFields (tc, year) {
  const month = tc.draw(gs.oneOf(gs.integers({ minValue: 1, maxValue: 12 }), gs.just(2)))
  const last = daysInMonth(year, month)
  const day = tc.draw(gs.oneOf(gs.integers({ minValue: 1, maxValue: last }), gs.just(last)))
  tc.assume(year > -4712 || month * 100 + day >= 1124)
  return { year, month, day }
}

function timeFields (tc) {
  return {
    hour: tc.draw(gs.integers({ minValue: 0, maxValue: 23 })),
    minute: tc.draw(gs.integers({ minValue: 0, maxValue: 59 })),
    second: tc.draw(gs.integers({ minValue: 0, maxValue: 59 })),
    micro: tc.draw(gs.oneOf(gs.just(0), gs.integers({ minValue: 0, maxValue: 999999 })))
  }
}

// IANA zones print offsets with seconds (local mean time, e.g. +05:53:28) up to about 16 hours;
// POSIX zones like '<x>-24' print whole minutes up to 24 hours
const offsets = gs.oneOf(
  gs.integers({ minValue: -(16 * 3600 - 1), maxValue: 16 * 3600 - 1 }),
  gs.integers({ minValue: -24 * 60, maxValue: 24 * 60 }).map((minutes) => minutes * 60)
)

// Local wall-clock minutes that a year skipped, e.g. when DST started.
// The parser builds dates in years 0-99 from the same date in 1900-1999.
function skippedMinutes (year) {
  const skipped = []
  let previous = new Date(year, 0, 1).getTimezoneOffset()
  for (let day = 1; day <= 366; day++) {
    const offset = new Date(year, 0, day + 1).getTimezoneOffset()
    if (offset !== previous) {
      for (let minute = 0; minute < 2 * 1440; minute++) {
        const local = new Date(year, 0, day, 0, minute)
        const wanted = new Date(Date.UTC(year, 0, day, 0, minute))
        const time = { month: wanted.getUTCMonth() + 1, day: wanted.getUTCDate(), hour: wanted.getUTCHours(), minute: wanted.getUTCMinutes() }
        if (local.getDate() !== time.day || local.getHours() !== time.hour || local.getMinutes() !== time.minute) {
          skipped.push(time)
        }
      }
    }
    previous = offset
  }
  return skipped
}

function sameTime (actual, expected) {
  return actual instanceof Date && Object.is(actual.getTime(), expected)
}

test('timestamptz output parses to the instant it names', function (t) {
  hegel.test((tc) => {
    const fields = { ...dateFields(tc, tc.draw(years(294276))), ...timeFields(tc) }
    const offset = tc.draw(offsets)
    // Feb 29 of 1 BC comes back as Mar 1: fixed by #45
    tc.assume(!(fields.year === 0 && fields.month === 2 && fields.day === 29))
    const wallClock = utcTime(fields)
    const instant = wallClock - offset * 1000
    // A wall-clock time past the Date range with an offset that brings the instant back inside it
    // (e.g. '275760-09-13 02:00:00+02') parses to Invalid Date: an open question, not covered here
    tc.assume(!(Math.abs(wallClock) > MAX_TIME && Math.abs(instant) <= MAX_TIME))

    const input = render({ ...fields, offset })
    const expected = Math.abs(instant) > MAX_TIME ? NaN : instant
    const actual = parse(input)
    if (!sameTime(actual, expected)) {
      throw new Error(`${input}: expected ${new Date(expected)}, got ${actual}`)
    }
  }, { testCases: 2000 })
  t.end()
})

test('timestamp and date output parse to the same local wall-clock time', function (t) {
  hegel.test((tc) => {
    const timeZone = tc.draw(gs.temporal.zones())
    const hasTime = tc.draw(gs.booleans())
    const fields = dateFields(tc, tc.draw(years(hasTime ? 294276 : 5874897)))
    if (hasTime) Object.assign(fields, timeFields(tc))

    const input = render(fields)
    withTimeZone(timeZone, () => {
      const expected = localDate(fields).getTime()
      const actual = parse(input)
      if (!sameTime(actual, expected)) {
        throw new Error(`${input} in ${timeZone}: expected ${localDate(fields)}, got ${actual}`)
      }
    })
  }, { testCases: 500 })
  t.end()
})

test('timestamp output in years 0-99 keeps local times that the same date in 1900-1999 skipped', function (t) {
  hegel.test((tc) => {
    const timeZone = tc.draw(gs.temporal.zones())
    const year = tc.draw(gs.integers({ minValue: 0, maxValue: 99 }))
    withTimeZone(timeZone, () => {
      const skipped = skippedMinutes(1900 + year)
      const fields = skipped.length > 0
        ? { year, ...timeFields(tc), ...tc.draw(gs.sampledFrom(skipped)) }
        : { ...dateFields(tc, year), ...timeFields(tc) }

      const input = render(fields)
      const expected = localDate(fields).getTime()
      const actual = parse(input)
      if (!sameTime(actual, expected)) {
        throw new Error(`${input} in ${timeZone}: expected ${localDate(fields)}, got ${actual}`)
      }
    })
  }, { testCases: 300 })
  t.end()
})
