const { restRequest, xgRequest } = require('./xg-api');

async function createAssessment(payload) {
  const rows = await restRequest('assessments', 'POST', payload);
  if (!Array.isArray(rows) || !rows[0] || !rows[0].id) throw new Error('未取得已保存的评估记录');
  return rows[0];
}

function listMyAssessments() {
  return xgRequest('/portal/my-assessments');
}

function listApprovedCounselors() {
  return restRequest('counselors?is_active=eq.true&review_status=eq.approved&order=created_at.desc', 'GET');
}

function updateAssessment(id, patch) {
  return restRequest('assessments?id=eq.' + encodeURIComponent(id), 'PATCH', patch);
}

function appointment(path, method, data, assessmentId) {
  const query = '?assessment_id=' + encodeURIComponent(assessmentId);
  return xgRequest('/portal/appointments' + path + query, method, data);
}

function getCounselorAvailability(assessmentId, counselorId, weekStart) {
  const query = '?assessment_id=' + encodeURIComponent(assessmentId) + '&counselor_id=' + encodeURIComponent(counselorId) + '&week_start=' + encodeURIComponent(weekStart);
  return xgRequest('/portal/appointments/availability' + query);
}

module.exports = {
  createAssessment, listMyAssessments, listApprovedCounselors, updateAssessment, getCounselorAvailability,
  createSession: data => restRequest('sessions', 'POST', data),
  savePcomsRating: data => restRequest('pcoms_ratings', 'POST', data),
  requestAppointment: (id, counselorId, startAt) => appointment('/request', 'POST', { assessment_id: id, counselor_id: counselorId, start_at: startAt }, id),
  listAppointments: id => appointment('', 'GET', undefined, id),
  submitAppointmentFeedback: (id, booking, amount, feedback) => appointment('/' + encodeURIComponent(booking) + '/feedback', 'POST', { amount, feedback }, id),
  cancelAppointment: (id, booking) => appointment('/' + encodeURIComponent(booking) + '/cancel', 'POST', {}, id)
};
