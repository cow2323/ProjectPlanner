/*
 * Supabase connection settings. See SETUP.md.
 *
 * Both values are safe to publish: the publishable key only allows what the database's
 * row level security rules allow (owners see their own projects; a share link opens one project,
 * where visitors can edit only the notepad sections shared with "can edit").
 * Only an sb_publishable_ key belongs here. Never a secret (sb_secret_) or service_role key.
 */
window.PP_CONFIG = {
  supabaseUrl: 'https://hryxohpggjqtfierlktv.supabase.co',
  supabaseAnonKey: 'sb_publishable_4fuYRqW14VzNOpPttQppbg_sgqwyNj4',
};
