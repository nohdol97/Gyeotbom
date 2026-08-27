/** CareOS domain rules are intentionally independent from HTTP. */
export const VISIT_STATUS = ['requested', 'confirmed', 'assigned', 'in_progress', 'report_submitted', 'completed', 'cancelled', 'incident_hold'];
const normal = { requested: ['confirmed', 'cancelled'], confirmed: ['assigned', 'cancelled'], assigned: ['in_progress', 'cancelled'], in_progress: ['report_submitted'], report_submitted: ['completed'], completed: [], cancelled: [], incident_hold: [] };
export function transitionVisit(visit, next, { role = 'operator', assigned = false, reportSubmitted = false, incidentOpen = false, resolved = false } = {}) {
  if (!VISIT_STATUS.includes(next)) throw new Error('알 수 없는 방문 상태입니다.');
  if (next === 'incident_hold') {
    if (!['confirmed', 'assigned', 'in_progress', 'report_submitted'].includes(visit.status)) throw new Error('이 상태에서는 안전 확인을 시작할 수 없습니다.');
    return { status: next, heldFromStatus: visit.status };
  }
  if (visit.status === 'incident_hold') {
    if (role !== 'operator' || !resolved || (next !== visit.heldFromStatus && next !== 'cancelled')) throw new Error('안전 확인이 끝난 뒤 운영자만 이전 상태로 복귀하거나 취소할 수 있습니다.');
    return { status: next, heldFromStatus: null };
  }
  if (!normal[visit.status].includes(next)) throw new Error('허용되지 않은 방문 상태 변경입니다.');
  if (next === 'in_progress' && (role !== 'manager' || !assigned)) throw new Error('배정된 곁봄 매니저만 방문을 시작할 수 있습니다.');
  if (next === 'report_submitted' && (role !== 'manager' || !reportSubmitted)) throw new Error('활동 기록을 제출한 뒤 방문을 마칠 수 있습니다.');
  if (next === 'completed' && (role !== 'operator' || incidentOpen)) throw new Error('열린 안전 확인이 있거나 권한이 없어 방문을 완료할 수 없습니다.');
  return { status: next, heldFromStatus: null };
}
export function transitionReport(status, next) {
  const allowed = { draft: ['submitted'], submitted: ['changes_requested', 'approved'], changes_requested: ['submitted'], approved: [] };
  if (!allowed[status]?.includes(next)) throw new Error('허용되지 않은 활동 기록 상태 변경입니다.');
  return next;
}
export function safeCsv(value) {
  const text = String(value ?? '');
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}
export function costOf(visit, assignment) { return Math.round((visit.actualMinutes * assignment.activityRate + visit.travelMinutes * assignment.travelRate) / 60 + visit.directCost); }
