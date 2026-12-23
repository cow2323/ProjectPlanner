// Sample data for the browser tests.
export const USER = { id: 'u1', email: 'ana@example.com', user_metadata: { full_name: 'Ana Lee' } };
export const PROJECT = '11111111-1111-4111-8111-111111111111';
export const TOKEN = '22222222-2222-4222-8222-222222222222';

export const items = () => {
  // Returns sample item rows: a folder with two files, and a README.
  return [
    { id: 'src', project_id: PROJECT, type: 'dir', name: 'src' },
    { id: 'a', project_id: PROJECT, parent_id: 'src', type: 'file', name: 'a.js', progress: 100, description: 'Login form' },
    { id: 'b', project_id: PROJECT, parent_id: 'src', type: 'file', name: 'b.js', progress: 0 },
    { id: 'readme', project_id: PROJECT, type: 'file', name: 'README.md', progress: 50 },
  ];
};

export const owner = (project = {}, extra = {}) => {
  // Builds a fake database for a signed-in owner with one project.
  return {
    user: USER, projects: [{ id: PROJECT, name: 'Site', ...project }], items: items(), ...extra,
  };
};

export const section = (share, access, lines = [{ id: 'l1', type: 'p', html: 'first line' }]) => {
  // Builds a shared notepad section with a heading and some lines.
  return [{ id: 'h1', type: 'h', html: 'Team notes', share, access }, ...lines];
};

export const visitor = (blocks, extra = {}) => {
  // Builds a fake database for a logged-out visitor with a share link.
  return {
    projects: [{ id: PROJECT, name: 'Site', share_token: TOKEN, notepad_blocks: blocks }], items: items(), ...extra,
  };
};
export const LINK = { search: `?share=${TOKEN}` };
