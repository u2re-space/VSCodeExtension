/**
 * The probe of the matcher of the globs.
 *
 * The probe shows which patterns find which paths. The model asks for the files of the
 * project with a pattern — and a pattern that finds nothing tells the model that the
 * project is empty.
 */
const globMatcher = (pattern) => {
    const text = String(pattern ?? '').trim();
    if (!text) return null;
    const body = text
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '\u0000')
        .replace(/\*/g, '[^/]*')
        .replace(/\?/g, '[^/]')
        .replace(/\u0000/g, '.*');
    const head = body.startsWith('.*') ? `^${body}` : `^(?:.*/)?${body}`;
    return new RegExp(`${head}(?:/.*)?$`, 'i');
};

const paths = [
    'src/components/menu/menu.tsx',
    'src/components/menu/menu.scss',
    'menu.tsx',
    'src/main.ts',
];

const patterns = [
    '**/*.tsx',
    '*.tsx',
    '**/menu/*.tsx',
    '**/*.scss',
    '**/*',
    'src/**/*.tsx',
    '**/menu.tsx',
    '*.{tsx,scss}',
    'src/components/**',
];

for (const pattern of patterns) {
    const matcher = globMatcher(pattern);
    const found = paths.filter((item) => matcher.test(item) || matcher.test(item.split('/').pop()));
    console.log(`${pattern.padEnd(18)} -> ${found.length ? found.join(', ') : '(nothing)'}`);
}
