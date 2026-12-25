'use strict';

function parseTime(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute, minutes: hour * 60 + minute, text: `${match[1]}:${match[2]}` };
}

function validTimezone(value) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: String(value || '') }).format(new Date());
    return true;
  } catch (error) {
    return false;
  }
}

function localTimeParts(now, timezone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(now);
  const hour = Number(parts.find(part => part.type === 'hour')?.value);
  const minute = Number(parts.find(part => part.type === 'minute')?.value);
  const second = Number(parts.find(part => part.type === 'second')?.value);
  return {
    hour,
    minute,
    second,
    minutes: hour * 60 + minute,
    seconds: second,
    text: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

function normalizeSchedule(input) {
  const start = parseTime(input.startTime);
  const end = parseTime(input.endTime);
  if (!start) throw new Error('开始时间格式必须为 HH:mm');
  if (!end) throw new Error('结束时间格式必须为 HH:mm');
  if (start.minutes === end.minutes) throw new Error('开始时间和结束时间不能相同');
  if (!validTimezone(input.timezone)) throw new Error('时区名称无效');
  return {
    enabled: input.enabled !== false,
    timezone: String(input.timezone).trim(),
    startTime: start.text,
    endTime: end.text,
  };
}

function isWithinWindow(now, schedule) {
  const normalized = normalizeSchedule(schedule);
  if (!normalized.enabled) return true;
  const local = localTimeParts(now, normalized.timezone);
  const current = local.minutes;
  const currentSecond = local.seconds;
  const start = parseTime(normalized.startTime).minutes;
  const end = parseTime(normalized.endTime).minutes;
  const atOrAfterStart = current > start || (current === start && currentSecond === 0);
  const atOrBeforeEnd = current < end || (current === end && currentSecond === 0);
  if (start < end) return atOrAfterStart && atOrBeforeEnd;
  return atOrAfterStart || atOrBeforeEnd;
}

module.exports = { parseTime, validTimezone, localTimeParts, normalizeSchedule, isWithinWindow };
