export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'MembaPay API',
    version: '1.0.0',
    description:
      'Administrator-controlled member management, payment scheduling, configurable penalty calculation, and SMS reminder API.',
  },
  servers: [{ url: '/api/v1', description: 'API v1' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/healthz': {
      get: { summary: 'Health check', security: [], responses: { '200': { description: 'OK' } } },
    },
    '/auth/setup-status': {
      get: { summary: 'Check whether initial admin exists', security: [], responses: { '200': { description: 'Setup status' } } },
    },
    '/auth/setup': {
      post: { summary: 'Create initial single administrator', security: [], responses: { '201': { description: 'Admin created' } } },
    },
    '/auth/login': {
      post: { summary: 'Admin login', security: [], responses: { '200': { description: 'JWT access + refresh tokens' } } },
    },
    '/auth/refresh': {
      post: { summary: 'Rotate refresh token', security: [], responses: { '200': { description: 'New token pair' } } },
    },
    '/auth/logout': { post: { summary: 'Logout current session', responses: { '200': { description: 'Logged out' } } } },
    '/auth/logout-all': { post: { summary: 'Revoke all sessions', responses: { '200': { description: 'All sessions revoked' } } } },
    '/auth/change-password': { post: { summary: 'Change admin password', responses: { '200': { description: 'Password changed' } } } },
    '/auth/me': { get: { summary: 'Get authenticated admin profile', responses: { '200': { description: 'Profile' } } } },
    '/dashboard': { get: { summary: 'Dashboard statistics and sections', responses: { '200': { description: 'Dashboard data' } } } },
    '/members': {
      get: { summary: 'List members', responses: { '200': { description: 'Paginated members' } } },
      post: { summary: 'Create member', responses: { '201': { description: 'Member created' } } },
    },
    '/members/{id}': {
      get: { summary: 'Get member details', responses: { '200': { description: 'Member' } } },
      put: { summary: 'Update member', responses: { '200': { description: 'Updated member' } } },
      delete: { summary: 'Delete member (blocked if financial records exist)', responses: { '200': { description: 'Deleted' } } },
    },
    '/members/{id}/summary': { get: { summary: 'Get complete member profile summary', responses: { '200': { description: 'Summary' } } } },
    '/members/{id}/archive': { post: { summary: 'Archive member', responses: { '200': { description: 'Archived' } } } },
    '/members/{id}/restore': { post: { summary: 'Restore archived member', responses: { '200': { description: 'Restored' } } } },
    '/schedules': {
      get: { summary: 'List payment schedules', responses: { '200': { description: 'Paginated schedules' } } },
      post: { summary: 'Create payment schedule', responses: { '201': { description: 'Schedule created' } } },
    },
    '/schedules/occurrences': { get: { summary: 'List schedule occurrences (calendar/due/overdue)', responses: { '200': { description: 'Occurrences' } } } },
    '/schedules/{id}': {
      get: { summary: 'Get schedule', responses: { '200': { description: 'Schedule' } } },
      put: { summary: 'Update schedule (future open occurrences only)', responses: { '200': { description: 'Updated' } } },
    },
    '/schedules/{id}/pause': { post: { summary: 'Pause schedule', responses: { '200': { description: 'Paused' } } } },
    '/schedules/{id}/resume': { post: { summary: 'Resume schedule', responses: { '200': { description: 'Resumed' } } } },
    '/schedules/{id}/cancel': { post: { summary: 'Cancel schedule', responses: { '200': { description: 'Cancelled' } } } },
    '/schedules/occurrences/{id}/not-paid': { post: { summary: 'Mark due-date occurrence as Not Paid (starts overdue penalties & SMS)', responses: { '200': { description: 'Marked overdue' } } } },
    '/schedules/occurrences/{id}/extend': { post: { summary: 'Grant grace period extension on an occurrence', responses: { '200': { description: 'Extension granted' } } } },
    '/payments': {
      get: { summary: 'List payments', responses: { '200': { description: 'Paginated payments' } } },
      post: { summary: 'Record payment (full, partial, overpayment)', responses: { '201': { description: 'Payment recorded' } } },
    },
    '/payments/apply-credit': { post: { summary: 'Apply member credit balance to open installment', responses: { '200': { description: 'Credit applied' } } } },
    '/penalties': { get: { summary: 'List penalties', responses: { '200': { description: 'Paginated penalties' } } } },
    '/penalties/rules': {
      get: { summary: 'List penalty rules', responses: { '200': { description: 'Rules' } } },
      post: { summary: 'Create penalty rule', responses: { '201': { description: 'Rule created' } } },
    },
    '/penalties/rules/{id}': { put: { summary: 'Update penalty rule', responses: { '200': { description: 'Updated' } } } },
    '/penalties/manual': { post: { summary: 'Add manual penalty', responses: { '201': { description: 'Penalty added' } } } },
    '/penalties/{id}/waive': { post: { summary: 'Partially or fully waive penalty', responses: { '200': { description: 'Waived' } } } },
    '/penalties/{id}/cancel': { post: { summary: 'Cancel penalty', responses: { '200': { description: 'Cancelled' } } } },
    '/sms/logs': { get: { summary: 'List SMS logs', responses: { '200': { description: 'Paginated SMS logs' } } } },
    '/sms/stats': { get: { summary: 'SMS delivery statistics', responses: { '200': { description: 'Stats' } } } },
    '/sms/send': { post: { summary: 'Send manual SMS', responses: { '201': { description: 'SMS queued' } } } },
    '/sms/templates': { get: { summary: 'List SMS templates', responses: { '200': { description: 'Templates' } } } },
    '/sms/templates/{id}': { put: { summary: 'Update SMS template', responses: { '200': { description: 'Updated' } } } },
    '/sms/templates/preview': { post: { summary: 'Preview SMS template', responses: { '200': { description: 'Preview' } } } },
    '/reports': { get: { summary: 'Generate financial report', responses: { '200': { description: 'Report JSON' } } } },
    '/reports/export/pdf': { get: { summary: 'Export financial report as PDF', responses: { '200': { description: 'PDF file' } } } },
    '/reports/export/excel': { get: { summary: 'Export financial report as Excel', responses: { '200': { description: 'XLSX file' } } } },
    '/settings': { get: { summary: 'Get masked settings', responses: { '200': { description: 'Settings' } } } },
    '/settings/sms-provider': {
      get: { summary: 'Get masked SMS provider config', responses: { '200': { description: 'SMS config' } } },
      put: { summary: 'Update SMS provider config', responses: { '200': { description: 'Updated' } } },
    },
    '/settings/reminders': {
      get: { summary: 'Get reminder settings', responses: { '200': { description: 'Reminder config' } } },
      put: { summary: 'Update reminder settings', responses: { '200': { description: 'Updated' } } },
    },
    '/admin/profile': {
      get: { summary: 'Get admin profile', responses: { '200': { description: 'Profile' } } },
      put: { summary: 'Update admin profile', responses: { '200': { description: 'Updated' } } },
    },
    '/admin/audit-logs': { get: { summary: 'List audit logs', responses: { '200': { description: 'Audit logs' } } } },
  },
};

