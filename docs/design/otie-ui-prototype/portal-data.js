/* Otie portal: demo data for the Tan family (the same family as the onboarding).
   Everything here is made up. Nothing is sent anywhere. */
window.OTIE = {
  meta: { family: 'Tan family', todayIndex: 1, todayLabel: 'Tuesday 20 October', weekLabel: 'Mon 19 to Sun 25 Oct', now: '7:45am' },

  colours: [['#3a74c9', 'Blue'], ['#2e9466', 'Green'], ['#c97a26', 'Amber'], ['#a8509a', 'Plum'], ['#E58C75', 'Coral'], ['#A2AA8C', 'Sage']],

  people: {
    maya:  { id: 'maya',  name: 'Maya',  full: 'Maya Tan',  role: 'admin',   roleLabel: 'Parent · admin',    colour: '#3a74c9', chat: true,  email: 'maya@example.com',  joined: '16 Oct' },
    arjun: { id: 'arjun', name: 'Arjun', full: 'Arjun Tan', role: 'coadmin', roleLabel: 'Parent · co-admin', colour: '#2e9466', chat: true,  email: 'arjun@example.com',   joined: '16 Oct' },
    aarav: { id: 'aarav', name: 'Aarav', full: 'Aarav Tan', role: 'child',   roleLabel: 'Child · own chat',  colour: '#c97a26', chat: true,  age: 14, level: 'Sec 2', joined: '17 Oct' },
    ethan: { id: 'ethan', name: 'Ethan', full: 'Ethan Tan', role: 'profile', roleLabel: 'Child · profile',   colour: '#a8509a', chat: false, age: 5, level: 'K2' },
  },

  days: ['Mon 19', 'Tue 20', 'Wed 21', 'Thu 22', 'Fri 23', 'Sat 24', 'Sun 25'],

  // every item has exactly one owner; kind says where it came from
  week: [
    { id: 'mon-drop', d: 0, t: '07:30', title: 'School drop-off', sub: 'Aarav and Ethan', owner: 'arjun', src: 'Family calendar', kind: 'calendar' },
    { id: 'mon-form', d: 0, t: '20:00', title: 'Excursion form', sub: 'Signed', owner: 'maya', src: 'Parents Gateway', kind: 'portal' },
    { id: 'tue-drop', d: 1, t: '07:30', title: 'School drop-off', sub: 'Aarav and Ethan', owner: 'arjun', src: 'Family calendar', kind: 'calendar' },
    { id: 'tue-swim', d: 1, t: '17:30', title: "Ethan's swim", sub: 'Bishan pool', owner: 'maya', src: "Maya's calendar", kind: 'calendar' },
    { id: 'tue-zoo', d: 1, t: '20:00', title: 'Sign the zoo trip form', sub: 'Only a parent can sign', owner: 'maya', src: 'Parents Gateway', kind: 'portal' },
    { id: 'wed-sls', d: 2, t: '09:00', title: 'SLS, 3 due', sub: 'Science, Maths', owner: 'aarav', src: 'SLS', kind: 'portal' },
    { id: 'wed-fees', d: 2, t: '12:00', title: 'School fees, $45', sub: 'Due today', owner: 'maya', src: 'School mail', kind: 'mail' },
    { id: 'wed-gap', d: 2, t: '15:30', title: 'Ethan pickup', sub: 'No one is free yet', owner: null, gap: true, src: 'Otie spotted this', kind: 'otie' },
    { id: 'thu-swim', d: 3, t: '16:00', title: 'Swim', sub: 'Aarav · moved from Tue', owner: 'arjun', src: 'Swim school mail', kind: 'mail' },
    { id: 'thu-call', d: 3, t: '17:00', title: 'Client call', sub: 'Outlook · busy', owner: 'maya', src: 'Outlook', kind: 'calendar', clash: 'thu-pick' },
    { id: 'thu-pick', d: 3, t: '17:30', title: 'Ethan pickup', sub: 'Enrichment class', owner: 'maya', src: 'Family calendar', kind: 'calendar', clash: 'thu-call' },
    { id: 'fri-ptm', d: 4, t: '16:00', title: 'PTM', sub: 'Booked by Otie', owner: 'maya', src: 'School mail', kind: 'mail', otie: true },
    { id: 'fri-costume', d: 4, t: '19:00', title: 'Book week costume', sub: 'Due Fri 30 Oct', owner: 'arjun', src: "Maya's voice note", kind: 'voice', otie: true },
    { id: 'sat-snacks', d: 5, t: '09:00', title: 'Class snacks', sub: 'Morning', owner: 'arjun', was: 'maya', src: '2B parents group', kind: 'whatsapp' },
    { id: 'sat-tuition', d: 5, t: '10:00', title: 'Maths tuition', sub: 'Mr Goh', owner: 'aarav', src: 'Mr Goh tuition group', kind: 'whatsapp' },
    { id: 'sun-dinner', d: 6, t: '19:00', title: 'Family dinner', sub: "At Nani's", owner: 'maya', src: 'Family calendar', kind: 'calendar' },
  ],

  changes: [
    { id: 'c1', text: 'Swim moved to Thu 4pm', item: 'thu-swim' },
    { id: 'c2', text: 'Otie booked the PTM, Fri 4pm', item: 'fri-ptm' },
    { id: 'c3', text: 'Arjun took Saturday snacks', item: 'sat-snacks' },
  ],

  approvals: [
    { id: 'hotel', who: 'maya', kind: 'book', label: 'Book and pay', title: 'Penang hotel, 12 to 14 Dec',
      rows: [['Where', 'Gurney Drive, Penang'], ['Rooms', '2 rooms, 2 nights'], ['Amount', 'S$684'], ['Pay with', 'Card ending 4242'], ['Cancel', 'Free until 5 Dec']],
      yes: 'Yes, book', doing: 'Booking', done: 'Booked · PNG-55821', when: '7:12am', trip: 'penang', tripItem: 'hotel' },
    { id: 'coach', who: 'maya', kind: 'send', label: 'Send mail', title: 'Mail to Coach Tan',
      rows: [['To', 'Coach Tan, swim school'], ['From', 'maya@example.com'], ['Subject', 'Aarav on Thursday']],
      quote: 'Hi Coach Tan, Aarav will miss swim on Thursday 22 Oct for a school trip. He will be back next week. Thanks, Maya',
      yes: 'Yes, send', doing: 'Sending', done: 'Sent', when: '7:20am' },
    { id: 'ptm-invite', who: 'maya', kind: 'accept', label: 'Accept invite', title: 'PTM with Ms Lim',
      rows: [['When', 'Fri 23 Oct, 4:00 to 4:20pm'], ['Calendar', 'maya@example.com'], ['From', 'Ms Lim, form teacher']],
      yes: 'Yes, accept', doing: 'Accepting', done: 'Accepted', when: 'Yesterday' },
    { id: 'gala', who: 'arjun', kind: 'accept', label: 'Accept invite', title: 'Swim gala helpers',
      rows: [['When', 'Sat 31 Oct, 8 to 11am'], ['Calendar', 'arjun@example.com'], ['From', 'Swim school']],
      yes: 'Yes, accept', doing: 'Accepting', done: 'Accepted', when: '7:30am' },
  ],
  // made from the Trip page's Book button
  bookable: {
    hill: { id: 'hill', who: 'maya', kind: 'book', label: 'Book and pay', title: 'Penang Hill funicular, Sun 13 Dec',
      rows: [['Tickets', '4 return tickets'], ['Amount', 'S$60'], ['Pay with', 'Card ending 4242'], ['Cancel', 'No refunds']],
      yes: 'Yes, book', doing: 'Booking', done: 'Booked · PH-2231', when: 'Just now', trip: 'penang', tripItem: 'hill' },
  },
  history: [
    { who: 'maya', when: 'Mon 19 Oct', title: 'Mail to the tuition centre', result: 'Sent', yes: true },
    { who: 'maya', when: 'Sun 18 Oct', title: 'Swim class top-up, S$120', result: 'You said no', yes: false },
    { who: 'maya', when: 'Fri 2 Oct', title: 'Piano lessons, S$180', result: 'Paid', yes: true },
    { who: 'arjun', when: 'Mon 19 Oct', title: 'Reply to the condo office', result: 'Sent', yes: true },
  ],

  // what Otie did; each can be undone for 24 hours
  done: [
    { id: 'd1', who: 'maya', text: 'Added the PTM, Fri 4pm, to the family calendar', when: '7:42am', undo: 'hide', item: 'fri-ptm', undone: 'Removed the PTM again' },
    { id: 'd2', who: 'maya', text: "Moved Aarav's swim to Thu 4pm", when: 'Yesterday', undo: 'swim', item: 'thu-swim', undone: 'Swim is back on Tue 4pm' },
    { id: 'd3', who: 'maya', text: 'Told Arjun about the book week costume', when: 'Yesterday', undo: 'note', undone: 'Otie told Arjun to ignore it' },
    { id: 'd4', who: 'arjun', text: 'Added swim gala helpers to your list', when: '7:30am', undo: 'note', undone: 'Removed it' },
  ],

  school: {
    aarav: {
      child: 'aarav', title: 'Aarav, Sec 2',
      sources: [
        { name: 'SLS', state: 'stale', when: 'Monday 8:02am', check: 'sls-aarav' },
        { name: 'Google Classroom', state: 'ok', when: '5 min ago' },
        { name: 'Parents Gateway', state: 'ok', when: '1 hour ago' },
        { name: 'School mail', state: 'ok', when: '12 min ago' },
      ],
      items: [
        { id: 'essay', type: 'due', title: 'English essay', sub: 'Argument, 500 words', when: 'Due Thu 22 Oct', src: 'Google Classroom' },
        { id: 'sci', type: 'late', title: 'Science worksheet', sub: 'Chapter 4, light', when: 'Was due Mon 19 Oct', src: 'SLS' },
        { id: 'chi', type: 'done', title: 'Chinese composition', sub: 'Handed in', when: 'Sun 18 Oct', src: 'SLS' },
        { id: 'wa2', type: 'test', title: 'Maths WA2', sub: 'Algebra, chapters 3 to 5', when: 'Tue 3 Nov', src: 'School mail' },
        { id: 'wa1', type: 'grade', title: 'Maths WA1', grade: '18 / 25', when: 'Returned Mon', src: 'SLS' },
        { id: 'eng-oral', type: 'grade', title: 'English oral', grade: 'B+', when: 'Returned Fri', src: 'Google Classroom' },
        { id: 'zoo', type: 'form', title: 'Zoo trip consent', sub: 'Only a parent can sign', when: 'By Fri 23 Oct', src: 'Parents Gateway' },
        { id: 'n1', type: 'news', title: 'Sports day moves to Fri 6 Nov', when: 'Today', src: 'School mail' },
        { id: 'n2', type: 'news', title: 'Library books are due back on Friday', when: 'Yesterday', src: 'Google Classroom' },
      ],
      fresh: [
        { id: 'hist', type: 'due', title: 'History source work', sub: 'Sources A and B', when: 'Due Fri 23 Oct', src: 'SLS' },
        { id: 'geo', type: 'grade', title: 'Geography quiz', grade: '9 / 10', when: 'Returned today', src: 'SLS' },
      ],
    },
    ethan: {
      child: 'ethan', title: 'Ethan, K2',
      sources: [{ name: 'Seesaw', state: 'ok', when: '20 min ago' }, { name: 'School mail', state: 'ok', when: '1 hour ago' }],
      items: [
        { id: 'costume', type: 'due', title: 'Book week costume', sub: 'Arjun is on it', when: 'Fri 30 Oct', src: "Maya's voice note" },
        { id: 'blue', type: 'due', title: 'Show and tell: something blue', when: 'Wed 21 Oct', src: 'Seesaw' },
        { id: 'zoo-e', type: 'form', title: 'Zoo outing form', sub: 'Signed by Maya', when: 'Done', src: 'School mail', signed: true },
        { id: 'n3', type: 'news', title: 'Ethan read his first sentence today', sub: 'Photo in Seesaw', when: 'Yesterday', src: 'Seesaw' },
      ],
    },
  },

  vault: {
    paused: false,
    items: [
      { id: 'sls-aarav', group: 'school', site: 'SLS', via: 'MIMS login', for: 'aarav', login: 'aarav.r', savedBy: 'maya', users: ['maya', 'arjun'], may: ['read'], last: 'Mon 8:02am', result: 'Needs a login check', warn: true },
      { id: 'gc-aarav', group: 'school', site: 'Google Classroom', via: 'School Google account', for: 'aarav', login: 'aarav.r@school.example', savedBy: 'maya', users: ['maya', 'arjun'], may: ['read'], last: 'Today 7:40am', result: 'Read 3 new posts' },
      { id: 'pg-maya', group: 'school', site: 'Parents Gateway', via: "Singpass on Maya's phone", for: 'maya', login: 'Singpass', savedBy: 'maya', users: ['maya'], may: ['read'], last: 'Today 6:50am', result: 'Read 1 new form' },
      { id: 'seesaw-ethan', group: 'school', site: 'Seesaw', via: 'Family account', for: 'ethan', login: 'tan.family', savedBy: 'maya', users: ['maya', 'arjun'], may: ['read'], last: 'Today 7:25am', result: 'Read 1 post' },
      { id: 'booking', group: 'booking', site: 'Booking.com', via: "Maya's login", for: 'maya', login: 'maya@example.com', savedBy: 'maya', users: ['maya', 'arjun'], may: ['read', 'book'], last: 'Sun 9:10pm', result: 'Searched Penang hotels' },
      { id: 'card-4242', group: 'pay', site: 'Card ending 4242', via: 'Visa · Maya', for: 'maya', login: null, savedBy: 'maya', users: ['maya'], may: ['pay'], last: 'Fri 2 Oct', result: 'Paid piano lessons, S$180' },
      { id: 'link-arjun', group: 'pay', site: 'Stripe Link', via: "Arjun's Link wallet", for: 'arjun', login: null, savedBy: 'arjun', users: ['arjun'], may: ['pay'], last: 'Not used yet', result: '' },
    ],
    log: [
      { when: 'Today 7:40am', item: 'gc-aarav', text: 'Read new posts', ok: true },
      { when: 'Today 7:25am', item: 'seesaw-ethan', text: 'Read 1 post', ok: true },
      { when: 'Today 6:50am', item: 'pg-maya', text: 'Read 1 new form', ok: true },
      { when: 'Mon 8:02am', item: 'sls-aarav', text: "Tried to read this week's work. SLS asked for a Singpass check.", ok: false },
      { when: 'Sun 9:10pm', item: 'booking', text: 'Searched Penang hotels, 12 to 14 Dec', ok: true },
      { when: 'Fri 2 Oct', item: 'card-4242', text: 'Paid piano lessons, S$180. Maya said yes.', ok: true },
    ],
  },
  platforms: ['SLS (MIMS)', 'Google Classroom (MIMS)', 'Microsoft Teams (MIMS)', 'Parents Gateway', 'Seesaw', 'Toddle', 'ManageBac', 'Canvas', 'Brightspace'],

  checks: { 'sls-aarav': { id: 'sls-aarav', site: 'SLS', child: 'aarav', step: 'Singpass check', owner: 'maya', expires: '7:58am' } },

  automations: [
    { id: 'a1', who: 'maya', name: 'School mail to the family calendar', freq: 'event', event: 'When school mail arrives', on: true, to: ['maya', 'arjun'], last: 'Today 7:42am', result: 'Added the PTM', ok: true },
    { id: 'a2', who: 'maya', name: 'Bills due in 3 days', freq: 'daily', time: '08:00', on: true, to: ['maya'], last: 'Mon 8:00am', result: 'School fees, $45', ok: true },
    { id: 'a3', who: 'maya', name: 'Trip page from booking mail', freq: 'event', event: 'When booking mail arrives', on: true, to: ['maya', 'arjun'], last: 'Sun 9:14pm', result: 'Updated Penang', ok: true },
    { id: 'a4', who: 'maya', name: '6pm summary', freq: 'daily', time: '18:00', on: true, to: ['maya'], last: 'Yesterday 6:00pm', result: 'Sent', ok: true },
    { id: 'a5', who: 'maya', name: 'Homework check', freq: 'weekdays', time: '19:00', on: true, to: ['maya', 'aarav'], last: 'Mon 7:00pm', result: 'SLS needs a login check', ok: false, fix: '#/vault/check/sls-aarav' },
    { id: 'a6', who: 'arjun', name: '6pm summary', freq: 'daily', time: '18:00', on: true, to: ['arjun'], last: 'Yesterday 6:00pm', result: 'Sent', ok: true },
    { id: 'a7', who: 'aarav', name: 'Homework list at 4pm', freq: 'weekdays', time: '16:00', on: true, to: ['aarav'], last: 'Mon 4:00pm', result: 'Sent', ok: true },
  ],
  suggestions: [
    { id: 's1', name: 'Pickup gaps, the night before', freq: 'daily', time: '20:00' },
    { id: 's2', name: 'Library books due', freq: 'weekly', day: 'Thu', time: '19:00' },
    { id: 's3', name: 'Tuition payment reminder', freq: 'monthly', time: '09:00' },
  ],

  trips: {
    penang: {
      id: 'penang', title: 'Penang', dates: 'Sat 12 to Mon 14 Dec', travellers: ['maya', 'arjun', 'aarav', 'ethan'],
      short: 'Fly out Saturday morning, two nights by Gurney Drive, Penang Hill on Sunday, home on Monday evening.',
      budget: 2400, updated: '9 min ago',
      bookings: [
        { id: 'flights', kind: 'Flights', title: 'Singapore to Penang, and back', sub: 'Sat 8:40am out · Mon 7:10pm back · 4 seats', price: 828, status: 'booked', ref: 'K7QX2P', src: "Maya's booking mail" },
        { id: 'hotel', kind: 'Stay', title: 'Penang hotel, 2 rooms', sub: '2 nights · free cancellation until 5 Dec', price: 684, status: 'waiting', approval: 'hotel', src: 'Found by Otie' },
      ],
      days: [
        { d: 'Sat 12 Dec', items: [{ id: 'land', t: '11:40am', title: 'Land in Penang', status: 'booked' }, { id: 'gurney', t: '7:00pm', title: 'Gurney Drive hawker dinner', pick: 'arjun', status: 'free' }] },
        { d: 'Sun 13 Dec', items: [{ id: 'hill', t: '9:30am', title: 'Penang Hill funicular', pick: 'aarav', price: 60, status: 'planned', approval: 'hill' }, { id: 'garden', t: '2:00pm', title: 'Botanic Gardens and the monkeys', pick: 'ethan', status: 'free' }, { id: 'art', t: '5:00pm', title: 'Street art walk, George Town', pick: 'maya', status: 'free' }] },
        { d: 'Mon 14 Dec', items: [{ id: 'out', t: '11:00am', title: 'Check out, late lunch', status: 'planned' }, { id: 'home', t: '7:10pm', title: 'Fly home', status: 'booked' }] },
      ],
    },
  },

  connections: {
    maya: {
      accounts: [
        { id: 'g1', provider: 'Google', email: 'maya@example.com', services: 'Gmail · Calendar', state: 'ok', sees: 'family', items: 3480 },
        { id: 'm1', provider: 'Microsoft', email: 'maya.work@example.com', services: 'Outlook · Calendar · Teams', state: 'attention', note: 'Microsoft asked you to sign in again', sees: 'busy', items: 1204 },
      ],
      number: { last4: '4567', since: '16 Oct' },
      whatsapp: { linked: true, groups: ['2B parents', 'Swim parents', 'Mr Goh tuition', 'Tan family'] },
      plan: { name: 'Claude', tier: 'Max', used: 85, resets: 'Monday 9am', state: 'ok' },
    },
    arjun: {
      accounts: [{ id: 'm2', provider: 'Microsoft', email: 'arjun@example.com', services: 'Outlook · Calendar · Teams', state: 'ok', sees: 'family', items: 2210 }],
      number: { last4: '8812', since: '16 Oct' },
      whatsapp: { linked: false, groups: [] },
      plan: { name: 'ChatGPT', tier: 'Plus', used: 40, resets: 'Thursday 2pm', state: 'ok' },
    },
    aarav: {
      accounts: [{ id: 'g3', provider: 'Google', email: 'aarav.r@school.example', services: 'Gmail · Classroom', state: 'ok', sees: 'busy', items: 640 }],
      number: { last4: '2290', since: '17 Oct' },
      whatsapp: { linked: true, groups: ['2B class', 'Chinese tuition'] },
      plan: { name: 'Claude', tier: 'Pro', used: 0, resets: 'Wednesday 6pm', state: 'reconnect' },
    },
  },
  groupsAvailable: ['2B parents', 'Swim parents', 'Mr Goh tuition', 'Tan family', 'Condo residents', 'Badminton Sundays', 'Office lunch'],

  settings: {
    maya: { talk: 'direct', summaryOn: true, summary: '18:00', quietFrom: '22:00', quietTo: '07:00', backup: true },
    arjun: { talk: 'warm', summaryOn: true, summary: '18:00', quietFrom: '23:00', quietTo: '06:30', backup: false },
    aarav: { talk: 'playful', summaryOn: false, summary: '16:00', quietFrom: '22:30', quietTo: '07:00', backup: false },
  },

  pages: [
    { id: 'week', label: 'Family Week', href: '#/p/week', who: ['maya', 'arjun', 'aarav'] },
    { id: 'school-aarav', label: 'School · Aarav', href: '#/p/school/aarav', who: ['maya', 'arjun', 'aarav'] },
    { id: 'school-ethan', label: 'School · Ethan', href: '#/p/school/ethan', who: ['maya', 'arjun'] },
    { id: 'trip-penang', label: 'Trip · Penang', href: '#/p/trip/penang', who: ['maya', 'arjun', 'aarav'] },
  ],

  invites: [
    { id: 'i3', name: 'Aarav', role: 'Child · own chat', state: 'used', when: 'Used 17 Oct' },
    { id: 'i2', name: 'Arjun', role: 'Co-admin', state: 'used', when: 'Used 16 Oct' },
    { id: 'i1', name: 'Arjun', role: 'Co-admin', state: 'expired', when: 'Expired 15 Oct · Arjun tried it, you sent a new one' },
  ],
};
