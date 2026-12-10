import { setAuditContext } from './db.js';

// Change history: before each request that can write, say who is making the change and what they are doing.
// The database triggers (lib/db.js) stamp that onto every row they record. Route handlers are synchronous,
// so the context set here is still the current one when the handler's writes happen.

// [method, path pattern, label, kind] — first match wins. kind 'delete' / 'grid' marks actions whose deletions
// can be restored from the recycle bin (see routes/history.js).
const ROUTES = [
  ['POST',   /^\/api\/allocations\/set-weeks?$/,        'Edited hours on the allocation grid', 'grid'],
  ['POST',   /^\/api\/allocations\/coalesce$/,          'Tidied up (merged identical bars)'],
  ['POST',   /^\/api\/allocations$/,                    'Added an allocation'],
  ['PATCH',  /^\/api\/allocations\/\d+$/,               'Edited an allocation'],
  ['DELETE', /^\/api\/allocations\/\d+$/,               'Deleted an allocation', 'delete'],
  ['POST',   /^\/api\/requirements$/,                   'Added a requirement'],
  ['PATCH',  /^\/api\/requirements\/\d+$/,              'Edited a requirement'],
  ['DELETE', /^\/api\/requirements\/\d+$/,              'Deleted a requirement', 'delete'],
  ['POST',   /^\/api\/role-lines\/set-weeks$/,          'Edited an open role\'s hours'],
  ['POST',   /^\/api\/role-lines\/\d+\/assign$/,        'Assigned a resource to an open role'],
  ['POST',   /^\/api\/role-lines\/release$/,            'Took a resource off (left the role open)'],
  ['POST',   /^\/api\/role-lines\/set-task$/,           'Changed a resource\'s task on the project'],
  ['POST',   /^\/api\/role-lines\/set-role$/,           'Changed a resource\'s role on the project'],
  ['POST',   /^\/api\/role-lines$/,                     'Added an open role'],
  ['PATCH',  /^\/api\/role-lines\/\d+$/,                'Changed an open role'],
  ['DELETE', /^\/api\/role-lines\/\d+$/,                'Deleted an open role', 'delete'],
  ['POST',   /^\/api\/projects\/\d+\/shift$/,           'Shifted the project\'s dates'],
  ['POST',   /^\/api\/projects\/\d+\/delay$/,           'Inserted a delay'],
  ['PATCH',  /^\/api\/projects\/\d+\/delays\/\d+$/,     'Changed a delay'],
  ['DELETE', /^\/api\/projects\/\d+\/delays\/\d+$/,     'Removed a delay'],
  ['PUT',    /^\/api\/projects\/\d+\/rates$/,           'Changed charge-out rates'],
  ['POST',   /^\/api\/projects\/\d+\/roster\/apply$/,   'Applied the roster'],
  [null,     /^\/api\/projects\/\d+\/roster/,           'Changed the roster'],
  ['POST',   /^\/api\/projects\/\d+\/merge$/,           'Merged a project into another'],
  ['POST',   /^\/api\/projects$/,                       'Added a project'],
  ['PATCH',  /^\/api\/projects\/\d+$/,                  'Edited a project'],
  ['DELETE', /^\/api\/projects\/\d+$/,                  'Deleted a project', 'delete'],
  ['POST',   /^\/api\/engineers$/,                      'Added a resource'],
  ['PATCH',  /^\/api\/engineers\/\d+$/,                 'Edited a resource'],
  ['DELETE', /^\/api\/engineers\/\d+$/,                 'Deleted a resource', 'delete'],
  ['POST',   /^\/api\/roles\/retag$/,                   'Cleaned up role names'],
  ['POST',   /^\/api\/roles\/reorder$/,                 'Reordered the role list'],
  ['POST',   /^\/api\/roles\/\d+\/merge$/,              'Merged a role into another'],
  ['POST',   /^\/api\/roles$/,                          'Added a role'],
  ['PATCH',  /^\/api\/roles\/\d+$/,                     'Edited a role'],
  ['DELETE', /^\/api\/roles\/\d+$/,                     'Deleted a role', 'delete'],
  ['POST',   /^\/api\/leave$/,                          'Added leave'],
  ['PATCH',  /^\/api\/leave\/\d+$/,                     'Edited leave'],
  ['DELETE', /^\/api\/leave\/\d+$/,                     'Deleted leave', 'delete'],
  ['POST',   /^\/api\/unavailability$/,                 'Added time off'],
  ['PATCH',  /^\/api\/unavailability\/\d+$/,            'Edited time off'],
  ['DELETE', /^\/api\/unavailability\/\d+$/,            'Deleted time off', 'delete'],
  ['POST',   /^\/api\/history\/restore$/,               'Restored from the recycle bin'],
  ['POST',   /^\/api\/import$/,                         'Imported from Excel', 'import'],
];

export function describeRequest(method, path) {
  for (const [m, re, label, kind] of ROUTES) if ((!m || m === method) && re.test(path)) return { label, kind: kind || '' };
  return { label: `${method} ${path.replace(/^\/api/, '')}`, kind: '' };
}

export function auditMiddleware(req, _res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && req.path.startsWith('/api')) {
    setAuditContext({ user: req.user?.email, name: req.user?.name, ...describeRequest(req.method, req.path) });
  }
  next();
}
