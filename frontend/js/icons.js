/*
 * File types: their icons, labels, and which file extensions pick them automatically.
 * An item's `icon` field holds a type key chosen by hand, or null for "pick from the file name".
 */
const FileTypes = (() => {
  const svg = (inner) => {
    // Wraps icon shapes in a 16×16 drawing.
    return `<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  };
  const page = '<path d="M4 1.5h5L12.5 5v9.5h-8.5z"/><path d="M9 1.5V5h3.5"/>';
  const dot = (cx, cy) => {
    // Draws a small filled dot.
    return `<circle cx="${cx}" cy="${cy}" r=".65" fill="currentColor" stroke="none"/>`;
  };

  // Order here is the order shown in the icon picker.
  const TYPES = [
    { key: 'text', label: 'Text',
      exts: 'txt md markdown pdf log rst nfo',
      svg: svg(`${page}<path d="M6 8h4.5M6 10.25h4.5M6 12.5h3"/>`) },
    { key: 'document', label: 'Document',
      exts: 'doc docx pages odt rtf wpd',
      svg: svg(`${page}<rect x="5.75" y="7" width="5" height="2" rx=".4" fill="currentColor" stroke="none"/><path d="M5.75 11h5M5.75 13h3.5"/>`) },
    { key: 'code', label: 'Code',
      exts: 'js mjs cjs ts tsx jsx py rb go rs java kt kts swift c h cc cpp hpp cs php html htm css scss sass less vue svelte sh bash zsh fish ps1 bat sql lua r dart m mm scala pl ex exs erl hs clj ipynb gd glsl hlsl wasm',
      names: 'makefile dockerfile gemfile rakefile procfile',
      svg: svg('<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 3l-2 10"/>') },
    { key: 'config', label: 'Config / settings',
      exts: 'json jsonc yaml yml toml ini env cfg conf xml plist properties lock editorconfig gitignore gitattributes npmrc nvmrc prettierrc eslintrc babelrc',
      svg: svg('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.75v2M8 12.25v2M1.75 8h2M12.25 8h2M3.6 3.6 5 5M11 11l1.4 1.4M3.6 12.4 5 11M11 5l1.4-1.4"/>') },
    { key: 'sheet-music', label: 'Sheet music',
      exts: 'musicxml mxl sib mscz mscx mus musx ly gp gpx gp5 abc dorico',
      svg: svg('<path d="M1.5 5h13M1.5 8h13M1.5 11h13" stroke-opacity=".45"/><path d="M9.6 12.4V3.5l3 1.3"/><ellipse cx="8.1" cy="12.4" rx="1.7" ry="1.25" fill="currentColor" stroke="none"/>') },
    { key: 'audio', label: 'Audio recording',
      exts: 'wav mp3 aiff aif flac m4a ogg oga opus wma aac caf alac amr',
      svg: svg('<path d="M2 8h.5M4.5 5.5v5M7 3v10M9.5 5v6M12 6.5v3M14 8h.5"/>') },
    { key: 'audio-project', label: 'Audio project',
      exts: 'logicx band als alp ptx ptf flp rpp cpr npr song aup aup3 reason bwproject',
      svg: svg('<path d="M4 2v12M8 2v12M12 2v12"/><rect x="2.6" y="8.5" width="2.8" height="2" rx=".5" fill="currentColor"/><rect x="6.6" y="4" width="2.8" height="2" rx=".5" fill="currentColor"/><rect x="10.6" y="10" width="2.8" height="2" rx=".5" fill="currentColor"/>') },
    { key: 'midi', label: 'MIDI',
      exts: 'mid midi smf kar',
      svg: svg('<rect x="1.5" y="3" width="13" height="10" rx="1"/><path d="M5.8 8.5V13M10.2 8.5V13"/><rect x="4.8" y="3" width="2" height="5.5" fill="currentColor" stroke="none"/><rect x="9.2" y="3" width="2" height="5.5" fill="currentColor" stroke="none"/>') },
    { key: 'movie', label: 'Movie',
      exts: 'mp4 mov avi mkv webm m4v wmv mxf r3d braw mts m2ts 3gp flv mpg mpeg',
      svg: svg('<rect x="1.5" y="3" width="13" height="10" rx="1"/><path d="M4.5 3v10M11.5 3v10M1.5 5.5h3M1.5 8h3M1.5 10.5h3M11.5 5.5h3M11.5 8h3M11.5 10.5h3"/>') },
    { key: 'movie-edit', label: 'Movie edit',
      exts: 'prproj drp drt fcpxml fcpbundle fcpxmld aep aepx veg vf imovieproj otio edl kdenlive mlt',
      svg: svg('<circle cx="4.5" cy="11.5" r="2"/><circle cx="11.5" cy="11.5" r="2"/><path d="M5.9 10.1 12.5 2.5M10.1 10.1 3.5 2.5"/>') },
    { key: 'script', label: 'Script / screenplay',
      exts: 'fdx fountain celtx highland fadein wdz',
      svg: svg(`<rect x="3.5" y="1.5" width="9" height="13" rx="1"/>${dot(5.3, 4)}${dot(5.3, 8)}${dot(5.3, 12)}<path d="M7.2 4.5h3.6M8 7h2M7.2 9.5h3.6M8 12h2"/>`) },
    { key: 'subtitles', label: 'Subtitles / captions',
      exts: 'srt vtt ass ssa sub sbv ttml dfxp scc', // not .stl: far more often a 3D-print model
      svg: svg('<rect x="1.5" y="3" width="13" height="10" rx="1.5"/><path d="M4 9.5h5M10.5 9.5H12M4 11.5h2.5M8 11.5h4"/>') },
    { key: 'image', label: 'Image / photo',
      exts: 'png jpg jpeg gif webp heic heif tif tiff bmp svg ico avif raw cr2 cr3 nef arw dng orf raf rw2',
      svg: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><circle cx="5.5" cy="6" r="1.25"/><path d="m2 12 4-4 3 3 2-2 3.5 3.5"/>') },
    { key: 'design', label: 'Design / artwork',
      exts: 'psd psb ai fig sketch xd afdesign afphoto afpub indd idml kra procreate clip xcf cdr eps',
      svg: svg('<path d="M8 14.5 3.5 7 8 1.5 12.5 7z"/><path d="M8 1.5V8"/><circle cx="8" cy="9" r="1"/>') },
    { key: 'spreadsheet', label: 'Spreadsheet / data',
      exts: 'xlsx xls xlsm csv tsv numbers ods parquet',
      svg: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1"/><path d="M1.5 6h13M1.5 9.5h13M6 2.5v11M10.25 2.5v11"/>') },
    { key: 'presentation', label: 'Presentation',
      exts: 'ppt pptx key odp',
      svg: svg('<rect x="1.5" y="2" width="13" height="8.5" rx="1"/><path d="M8 10.5V13M5 14.5l3-1.5 3 1.5M4.5 7.5l2-2 2 1.5 3-3"/>') },
    { key: '3d', label: '3D / animation',
      exts: 'blend fbx obj stl gltf glb usd usda usdc usdz 3ds max ma mb c4d dae abc ply 3mf',
      svg: svg('<path d="M8 1.5 14 4.75v6.5L8 14.5 2 11.25v-6.5z"/><path d="M2 4.75 8 8l6-3.25M8 8v6.5"/>') },
    { key: 'font', label: 'Font',
      exts: 'ttf otf woff woff2 eot ttc',
      svg: svg('<path d="M2 13 5.5 3 9 13M3.3 9.5h4.4"/><circle cx="12" cy="11" r="2"/><path d="M14 9v4"/>') },
    { key: 'archive', label: 'Archive',
      exts: 'zip rar 7z tar gz tgz bz2 xz zst dmg iso',
      svg: svg('<rect x="2.5" y="1.5" width="11" height="13" rx="1"/><path d="M8 1.5v1.2M8 3.9v1.2M8 6.3v1.2"/><rect x="6.6" y="8.7" width="2.8" height="3.3" rx=".6"/>') },
    { key: 'other', label: 'Other',
      exts: '',
      svg: svg(page) },
  ];

  const byKey = new Map(TYPES.map((t) => [t.key, t]));
  const byExt = new Map();
  const byName = new Map();
  for (const t of TYPES) {
    t.exts.split(/\s+/).filter(Boolean).forEach((e) => { if (!byExt.has(e)) byExt.set(e, t.key); });
    (t.names || '').split(/\s+/).filter(Boolean).forEach((n) => byName.set(n, t.key));
  }

  const detect = (name) => {
    // The type a file name implies, e.g. "theme.WAV" → "audio", ".env" → "config".
    const n = String(name || '').trim().toLowerCase();
    if (byName.has(n)) return byName.get(n);
    const dot = n.lastIndexOf('.');
    if (dot === -1) return 'other';
    return byExt.get(n.slice(dot + 1)) || 'other';
  };

  const of = (item) => {
    // The type to show for a file item: the hand-picked one, else detected from its name.
    return item.icon && byKey.has(item.icon) ? item.icon : detect(item.name);
  };

  return {
    TYPES,
    detect,
    of,
    isValid: (key) => {
      // Tells whether a type key exists.
      return byKey.has(key);
    },
    label: (key) => {
      // Returns the display name of a type, or the "other" one if unknown.
      return (byKey.get(key) || byKey.get('other')).label;
    },
    svg: (key) => {
      // Returns the drawing for a type, or the "other" one if unknown.
      return (byKey.get(key) || byKey.get('other')).svg;
    },
  };
})();
