// PROTOTYPE · throwaway. Fake Design Reviews, shaped after ADR 0001/0003 and the #52 Answer JSON.
const k = (page, state) => `${page}/${state}`;

export function seed() {
  return {
    reviews: [
      {
        id: 'dr_01jd3k8w2m',
        title: 'Deck style for the Dev Live talk',
        project: 'devlive-talk',
        callsign: 'CLAUDE·devlive-talk',
        agent: 3,
        status: 'in_review',
        source: { kind: 'contents', token: 'deck', label: 'Contents · 8 files · 41 KB' },
        variants: [
          { id: 'A', label: 'Field Notebook', slug: 'notebook' },
          { id: 'B', label: 'Topographic Survey', slug: 'topo' },
          { id: 'C', label: 'Mission Control, 1969', slug: 'mission' },
          { id: 'D', label: 'Engineering Blueprint', slug: 'blueprint' },
        ],
        scopes: [
          { page: 'title', state: 'default' },
          { page: 'agenda', state: 'default' },
        ],
        removed: [],
        verdicts: {},
        comments: [],
        drafts: [],
        actions: [],
        nextComment: 1,
        revisions: [
          {
            n: 1,
            round: 'r_ym1wkx95ye5f',
            status: 'pending',
            received: '14:02',
            context:
              'Four directions for the 25-minute Dev Live deck. Same two slides in each. Pick one, or tell me what to mix. Projected on a 16:9 screen in a bright room.',
            changed: [],
            carry: [],
            rubric: {
              scale: { min: 1, max: 5, labels: { 1: 'Poor', 3: 'OK', 5: 'Great' } },
              criteria: [
                { id: 'legibility', label: 'Legible from the back row' },
                { id: 'tone', label: 'Fits a developer audience' },
                { id: 'memorable', label: 'Memorable' },
              ],
            },
            recommended: 'B',
            warnings: [{ code: 'root_relative_urls', files: ['blueprint/agenda.html'] }],
            draft: blankDraft(),
          },
        ],
      },
      {
        id: 'dr_01jd4p7q3x',
        title: 'Training Track app screens',
        project: 'training-track',
        callsign: 'OMP·training-track',
        agent: 5,
        status: 'in_review',
        source: { kind: 'dev', token: 'dev-tt', label: 'Dev server · localhost:3310 via preview proxy', hmr: 12, sourceRef: 'a1b2c3d+dirty' },
        variants: null,
        scopes: [
          { page: 'today', state: 'default' },
          { page: 'today', state: 'empty' },
          { page: 'today', state: 'loading' },
          { page: 'session', state: 'running' },
          { page: 'session', state: 'paused' },
          { page: 'session', state: 'done' },
          { page: 'plan', state: 'week' },
          { page: 'plan', state: 'error' },
          { page: 'settings', state: 'default' },
        ],
        removed: [{ page: 'history', state: 'default' }],
        verdicts: {
          [k('today', 'default')]: { verdict: 'approve', rev: 2 },
          [k('today', 'empty')]: { verdict: 'approve', rev: 1 },
          [k('session', 'running')]: { verdict: 'approve', rev: 2 },
          [k('settings', 'default')]: { verdict: 'approve', rev: 2 },
          [k('plan', 'error')]: { verdict: null, rev: null, changedIn: 3, was: 'reject' },
          [k('session', 'paused')]: { verdict: null, rev: null, changedIn: 3, was: 'approve' },
        },
        comments: [
          {
            id: 'c1', page: 'today', state: 'default', variant: null, status: 'resolved', created: 1, viewport: 1440, theme: 'light',
            thread: [
              { by: 'human', rev: 1, action: 'comment', text: 'Streak ring is too small next to the distance.' },
              { by: 'agent', rev: 2, action: 'resolved', text: 'Ring is now 96 px and sits in its own card.' },
            ],
          },
          {
            id: 'c2', page: 'session', state: 'running', variant: null, status: 'declined', created: 1, viewport: 390, theme: 'dark',
            thread: [
              { by: 'human', rev: 1, action: 'comment', text: 'Buzz the phone at each km.' },
              { by: 'agent', rev: 2, action: 'declined', text: 'The web app cannot vibrate on iOS Safari. Voice cue each km instead.' },
            ],
          },
          {
            id: 'c3', page: 'history', state: 'default', variant: null, status: 'open', created: 2, viewport: 834, theme: 'light',
            thread: [{ by: 'human', rev: 2, action: 'comment', text: 'Group runs by week, not by month.' }],
          },
          {
            id: 'c4', page: 'plan', state: 'week', variant: null, status: 'open', created: 2, viewport: 1440, theme: 'light',
            thread: [
              { by: 'human', rev: 2, action: 'comment', text: 'Week should start on the day the plan started.' },
            ],
            // Rev 3 carries a reply for c4: shown as the Agent's pending answer until Send.
          },
          {
            id: 'c5', page: 'plan', state: 'error', variant: null, status: 'open', created: 2, viewport: 390, theme: 'light',
            thread: [
              { by: 'human', rev: 2, action: 'comment', text: 'The error needs a way out, not just a red box.' },
            ],
          },
          {
            id: 'c6', page: 'session', state: 'paused', variant: null, status: 'open', created: 2, viewport: 390, theme: 'dark',
            thread: [{ by: 'human', rev: 2, action: 'comment', text: 'End session is too easy to hit by accident.' }],
          },
        ],
        drafts: [],
        actions: [],
        nextComment: 7,
        revisions: [
          {
            n: 1, round: 'r_q81mzt0a2b', status: 'answered', received: 'Mon 11:20', sentAt: 'Mon 11:48', changed: [], carry: [],
            sent: {
              overall: null, note: 'Good start. Fix the ring and the haptics.',
              verdicts: { [k('today', 'empty')]: 'approve', [k('today', 'default')]: 'reject' },
              comments: ['c1', 'c2'],
            },
          },
          {
            n: 2, round: 'r_3k2v9w8x7y', status: 'answered', received: 'Mon 16:05', sentAt: 'Mon 16:40', changed: [k('today', 'default')],
            carry: [
              { comment: 'c1', disposition: 'resolved', note: 'Ring is now 96 px and sits in its own card.' },
              { comment: 'c2', disposition: 'declined', note: 'The web app cannot vibrate on iOS Safari. Voice cue each km instead.' },
            ],
            sent: {
              overall: null, note: 'Close. Plan and paused need work.',
              verdicts: { [k('today', 'default')]: 'approve', [k('session', 'running')]: 'approve', [k('settings', 'default')]: 'approve', [k('plan', 'error')]: 'reject', [k('session', 'paused')]: 'approve' },
              comments: ['c3', 'c4', 'c5', 'c6'],
            },
          },
          {
            n: 3, round: 'r_49ynqmrzj22j', status: 'pending', received: '13:41',
            context: 'Rev 3. Plan error has a way out now, paused moved End session behind a hold. History is gone: it is merged into Plan. One question back on week start (c4).',
            changed: [k('plan', 'error'), k('session', 'paused')],
            carry: [
              { comment: 'c4', disposition: 'reply', note: 'Plans start on any day. Start the week on Monday and mark day 1, or start on day 1?' },
              { comment: 'c5', disposition: 'resolved', note: 'Added Try again and the offline note.' },
            ],
            rubric: {
              scale: { min: 1, max: 5 },
              criteria: [
                { id: 'clarity', label: 'Clear next action' },
                { id: 'density', label: 'Density fits a glance mid-run' },
              ],
            },
            questions: [],
            draft: blankDraft(),
          },
        ],
      },
      {
        id: 'dr_01jd5b2c6v',
        title: 'Habit app onboarding (iPhone screenshots)',
        project: 'habit-ios',
        callsign: 'CODEX·habit-ios',
        agent: 2,
        status: 'in_review',
        source: { kind: 'screenshots', token: 'shots1', label: 'Screenshots · 4 PNG', widths: { 'welcome/default': [390, 834], 'notify/default': [390], 'done/default': [390] } },
        variants: null,
        scopes: [
          { page: 'welcome', state: 'default' },
          { page: 'notify', state: 'default' },
          { page: 'done', state: 'default' },
        ],
        removed: [],
        verdicts: {},
        comments: [],
        drafts: [],
        actions: [],
        nextComment: 1,
        revisions: [
          {
            n: 1, round: 'r_bv7tg0cvw5x8', status: 'pending', received: '13:58', changed: [], carry: [],
            context: 'SwiftUI, so no HTML: screenshots from the simulator. Light mode only for now.',
            rubric: null, questions: [], draft: blankDraft(),
          },
        ],
      },
      {
        id: 'dr_01jd2a9f1e',
        title: 'Billing settings sheet',
        project: 'billing-ui',
        callsign: 'CURSOR·billing-ui',
        agent: 4,
        status: 'open',
        source: { kind: 'contents', token: 'bill1', label: 'Contents · 1 file · 2 KB' },
        variants: null,
        scopes: [{ page: 'settings', state: 'default' }],
        removed: [],
        verdicts: { [k('settings', 'default')]: { verdict: 'reject', rev: 2 } },
        comments: [
          {
            id: 'c1', page: 'settings', state: 'default', variant: null, status: 'open', created: 2, viewport: 834, theme: 'light',
            thread: [{ by: 'human', rev: 2, action: 'comment', text: 'Tax ID needs an edit affordance.' }],
          },
        ],
        drafts: [{ id: 'd1', page: 'settings', state: 'default', variant: null, text: 'Save should stay disabled until something changed.' }],
        actions: [],
        nextComment: 2,
        revisions: [
          { n: 1, round: 'r_aa11bb22cc', status: 'answered', received: 'Fri 09:10', sentAt: 'Fri 09:30', changed: [], carry: [], sent: { overall: null, note: '', verdicts: {}, comments: [] } },
          { n: 2, round: 'r_dd33ee44ff', status: 'answered', received: 'Fri 15:02', sentAt: 'Fri 15:20', changed: [], carry: [], sent: { overall: null, note: 'Tax ID first.', verdicts: { [k('settings', 'default')]: 'reject' }, comments: ['c1'] } },
        ],
      },
    ],
  };
}

export function blankDraft() {
  return { verdicts: {}, overall: null, overallNote: '', pick: null, mix: [], pickNote: '', scores: {}, note: '', qa: {} };
}
