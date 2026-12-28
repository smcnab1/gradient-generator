import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import {
  exportDirectory,
  exportFile,
  validateFilename,
} from '../src/lib/files';

test('portable filenames reject traversal, control characters and Windows device names', () => {
  for (const name of [
    '',
    '../x.png',
    '..\\x.png',
    '/x.png',
    'C:\\x.png',
    'x:foo.png',
    'x\u0000.png',
    'NUL.png',
    'NUL .png',
    'COM1.png',
    'LPT¹.png',
    'x.png ',
    'x.png.',
    'x.svg',
    '.png',
    'a'.repeat(241) + '.png',
  ])
    assert.throws(() => validateFilename(name, 'png'), name);
  assert.equal(
    validateFilename('Brand accent 2.PNG', 'png'),
    'Brand accent 2.PNG',
  );
  assert.equal(
    exportDirectory('~/Downloads'),
    path.join(homedir(), 'Downloads'),
  );
  assert.equal(exportDirectory(), path.join(homedir(), 'Downloads'));
  assert.throws(() => exportDirectory('relative'));
});

test('export directories preserve spaces and require a fully qualified path', () => {
  const home = 'C:\\Users\\Sam McNab';
  assert.equal(
    exportDirectory(undefined, path.win32, home),
    `${home}\\Downloads`,
  );
  assert.equal(
    exportDirectory('~/My Exports', path.win32, home),
    `${home}\\My Exports`,
  );
  assert.equal(
    exportDirectory('~\\My Exports', path.win32, home),
    `${home}\\My Exports`,
  );
  for (const directory of [
    'D:/My Exports',
    '\\\\server\\Shared Exports\\My Folder',
  ]) {
    assert.equal(exportDirectory(directory, path.win32, home), directory);
  }
  for (const directory of ['C:My Exports', '\\My Exports', '/My Exports']) {
    assert.throws(
      () => exportDirectory(directory, path.win32, home),
      /absolute/,
    );
  }
  assert.equal(
    exportDirectory('~/My Exports', path.posix, '/Users/Sam McNab'),
    '/Users/Sam McNab/My Exports',
  );
});

test('export writes successfully; cancellation, generation failure and replacement are explicit', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gradient export test-'));
  try {
    const options = {
      directory,
      filename: 'Brand accent.png',
      extension: 'png' as const,
      generate: async () => Buffer.from('first'),
      confirmOverwrite: async () => false,
    };
    assert.equal(await exportFile(options), true);
    const target = path.join(directory, options.filename);
    assert.equal(
      await exportFile({
        ...options,
        generate: async () => {
          throw Error('must not generate on cancel');
        },
      }),
      false,
    );
    await assert.rejects(
      exportFile({
        ...options,
        confirmOverwrite: async () => true,
        generate: async () => {
          throw Error('render failed');
        },
      }),
      /render failed/,
    );
    assert.equal(await readFile(target, 'utf8'), 'first');
    assert.equal(
      await exportFile({
        ...options,
        confirmOverwrite: async () => true,
        generate: async () => 'second',
      }),
      true,
    );
    assert.equal(await readFile(target, 'utf8'), 'second');
    assert.deepEqual(await readdir(directory), [options.filename]);
    await assert.rejects(
      exportFile({ ...options, directory: path.join(directory, 'missing') }),
    );
    await assert.rejects(exportFile({ ...options, directory: target }));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('export refuses a symbolic-link destination', async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gradient-test-'));
  const target = path.join(directory, 'original.png');
  try {
    await writeFile(target, 'original');
    try {
      await symlink(target, path.join(directory, 'alias.png'));
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        (error as NodeJS.ErrnoException).code !== 'EPERM'
      )
        throw error;
      context.skip('Windows account cannot create symbolic links');
      return;
    }
    await assert.rejects(
      exportFile({
        directory,
        filename: 'alias.png',
        extension: 'png',
        generate: async () => 'replacement',
        confirmOverwrite: async () => true,
      }),
      /regular file/,
    );
    assert.equal(await readFile(target, 'utf8'), 'original');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('destination races preserve competing files and clean temporary data', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gradient-test-'));
  try {
    const target = path.join(directory, 'race.png');
    await assert.rejects(
      exportFile({
        directory,
        filename: 'race.png',
        extension: 'png',
        confirmOverwrite: async () => true,
        generate: async () => {
          await writeFile(target, 'other');
          return 'ours';
        },
      }),
      /changed/,
    );
    assert.equal(await readFile(target, 'utf8'), 'other');
    assert.deepEqual(await readdir(directory), ['race.png']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test(
  'unwritable destination fails without changing an existing file',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), 'gradient-permission-'),
    );
    try {
      const target = path.join(directory, 'kept.png');
      await writeFile(target, 'original');
      await chmod(directory, 0o500);
      await assert.rejects(
        exportFile({
          directory,
          filename: 'kept.png',
          extension: 'png',
          generate: async () => 'replacement',
          confirmOverwrite: async () => true,
        }),
        (error: NodeJS.ErrnoException) =>
          error.code === 'EACCES' || error.code === 'EPERM',
      );
      assert.equal(await readFile(target, 'utf8'), 'original');
    } finally {
      await chmod(directory, 0o700);
      await rm(directory, { recursive: true, force: true });
    }
  },
);
