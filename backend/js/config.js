/*
 * Supabase and Google login settings. See SETUP.md.
 *
 * The Supabase values are safe to publish: the publishable key only allows what the database's
 * row level security rules allow (owners see their own projects; a share link opens one project,
 * where visitors can edit only the notepad sections shared with "can edit").
 * Only an sb_publishable_ key belongs here. Never a secret (sb_secret_) or service_role key.
 *
 * googleClientId is public too: Google puts it in every login request. It must be the client ID set in
 * Supabase's Google provider. Never put the Google client secret here. Without an ID, Google login goes
 * through Supabase's address instead.
 */
window.PP_CONFIG = {
  supabaseUrl: 'https://hryxohpggjqtfierlktv.supabase.co',
  supabaseAnonKey: 'sb_publishable_4fuYRqW14VzNOpPttQppbg_sgqwyNj4',
  googleClientId: '233581556791-nnq7fni79k6kmvhurau2q39pi2gre0t7.apps.googleusercontent.com',
};
