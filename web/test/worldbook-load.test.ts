import { beforeEach, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({entries:vi.fn(), bindings:vi.fn(), mine:vi.fn(), findByName:vi.fn(), write:vi.fn(), unbind:vi.fn(), create:vi.fn()}));
vi.mock('../src/lib/api', async original => ({...await original<typeof import('../src/lib/api')>(),fetchWorldbookEntries:api.entries,fetchRoleWorldbooks:api.bindings,fetchMyWorldbooks:api.mine,findWorldbookByName:api.findByName,patchWorldbookDocument:api.write,unbindWorldbook:api.unbind,createWorldbook:api.create}));
import { useWorldbookDraft } from '../src/lib/worldbook-draft';
const entry = {entryId:'entry',name:'Secret',content:'Reveal later.',keywords:['reveal'],secondaryKeywords:[],isEnabled:true,isConstant:false,semanticRecall:false};
beforeEach(() => {
  vi.resetAllMocks();
  api.entries.mockImplementation(async()=>structuredClone([entry]));api.bindings.mockResolvedValue([{worldbookId:'book',name:'Book'}]);api.mine.mockResolvedValue([]);api.findByName.mockResolvedValue(null);
});
it('retains the last known entries and baseline on failure, forbids saves, and recovers on retry', async () => {
  const book=useWorldbookDraft({untitled:()=>'',fallbackName:()=>'',language:()=>'en'});
  await book.load('tok','book','Book');
  api.entries.mockRejectedValueOnce(new Error('unavailable'));
  await book.load('tok','book','Book');
  expect(book.entries).toEqual([entry]);expect(book.original).toEqual([entry]);
  await expect(book.save('tok')).rejects.toThrow();expect(api.write).not.toHaveBeenCalled();
  await book.retryLoad('tok');
  expect(book.loadFailed).toBe(false);expect(book.entries[0].semanticRecall).toBe(false);
  book.entries[0].semanticRecall=true;await book.save('tok');
  expect(api.write).toHaveBeenCalledWith('book',expect.objectContaining({entries:[expect.objectContaining({semanticRecall:true})]}),'tok');
});
it('blocks saving while a retry is still loading', async () => {
  const book=useWorldbookDraft({untitled:()=>'',fallbackName:()=>'',language:()=>'en'});
  let resolve!:(value:typeof entry[])=>void;
  api.entries.mockReturnValueOnce(new Promise(r=>{resolve=r}));
  const pending=book.load('tok','book','Book');
  await expect(book.save('tok')).rejects.toThrow();
  expect(api.write).not.toHaveBeenCalled();resolve([entry]);await pending;
  expect(book.loadFailed).toBe(false);
});
it('keeps all bound books in review inputs across edit, replace, release and reset, without saving extra books', async () => {
  const book=useWorldbookDraft({untitled:()=>'',fallbackName:()=>'',language:()=>'en'});
  api.bindings.mockResolvedValue([{worldbookId:'older',name:'Older'},{worldbookId:'latest',name:'Latest'}]);
  api.entries.mockImplementation(async(id:string)=>[{...entry,entryId:id,content:id,isConstant:true}]);
  await book.loadBound('tok','role');
  expect(book.reviewEntries().map(e=>e.content)).toEqual(['older','latest']);
  expect(book.dirty()).toBe(false);
  book.entries[0].content='edited';
  expect(book.reviewEntries().map(e=>e.content)).toEqual(['older','edited']);
  expect(book.ops().map(o=>o.op)).toEqual([expect.objectContaining({op:'update',entryId:'latest',content:'edited'})]);
  book.release();
  expect(book.reviewEntries().map(e=>e.content)).toEqual(['older']);
  await book.pick({worldbookId:'older',name:'Older',description:'',entryCount:1,iconUrl:'',visibility:'private',tags:''},'tok');
  expect(book.reviewEntries().map(e=>e.content)).toEqual(['older']);
  book.entries[0].content='older edited';
  expect(book.reviewEntries().map(e=>e.content)).toEqual(['older edited']);
  book.reset();expect(book.reviewEntries()).toEqual([]);
});
it('does not present partial counts when an additional bound book fails, and retries the complete set', async () => {
  const book=useWorldbookDraft({untitled:()=>'',fallbackName:()=>'',language:()=>'en'});
  api.bindings.mockResolvedValue([{worldbookId:'older',name:'Older'},{worldbookId:'latest',name:'Latest'}]);
  api.entries.mockRejectedValueOnce(new Error('unavailable'));
  await book.loadBound('tok','role');
  expect(book.loadFailed).toBe(true);
  await expect(book.save('tok',{bindRoleId:'role'})).rejects.toThrow('worldbook_not_loaded');
  expect(api.write).not.toHaveBeenCalled();
  await book.retryLoad('tok');
  expect(book.loadFailed).toBe(false);expect(book.reviewEntries()).toHaveLength(2);
});

it('drops the auxiliary snapshot when that book becomes current and is saved before another replacement', async () => {
  const book=useWorldbookDraft({untitled:()=>'',fallbackName:()=>'',language:()=>'en'});
  api.bindings.mockResolvedValue([{worldbookId:'older',name:'Older'},{worldbookId:'latest',name:'Latest'}]);
  api.entries.mockImplementation(async(id:string)=>[{...entry,entryId:id,content:id,isConstant:true}]);
  await book.loadBound('tok','role');
  book.release();
  await book.pick({worldbookId:'older',name:'Older',description:'',entryCount:1,iconUrl:'',visibility:'private',tags:''},'tok');
  await book.save('tok',{bindRoleId:'role'});
  book.release();
  await book.pick({worldbookId:'third',name:'Third',description:'',entryCount:1,iconUrl:'',visibility:'private',tags:''},'tok');
  await book.save('tok',{bindRoleId:'role'});
  expect(book.reviewEntries().map(e=>e.content)).toEqual(['third']);
  book.release();await book.save('tok',{bindRoleId:'role'});
  expect(book.reviewEntries()).toEqual([]);
});

it('keeps edits made while entries are saving and reuses the created entry ID', async () => {
  const book = useWorldbookDraft({untitled:()=>'',fallbackName:()=>'',language:()=>'en'});
  await book.load('tok','book','Book');
  const created = { ...entry, entryId: undefined, name: 'New entry', content: 'Sent content' };
  book.entries = [{ ...entry, content: 'Sent update' }, created];
  let finish!: (value: { createdEntryIds: string[] }) => void;
  api.write.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  api.entries.mockResolvedValueOnce([{ ...entry, content: 'Sent update' }, { ...created, entryId: 'new' }]);
  const saved = book.save('tok');
  await vi.waitFor(() => expect(api.write).toHaveBeenCalledTimes(1));

  book.entries = book.entries.map(row => ({ ...row, content: row.content + ' plus typing' }));
  finish({ createdEntryIds: ['new'] });
  await saved;

  expect(book.entries.map(row => [row.entryId, row.content])).toEqual([
    ['entry','Sent update plus typing'],
    ['new','Sent content plus typing'],
  ]);
  expect(book.ops().map(({ op }) => [op.op, 'entryId' in op ? op.entryId : undefined])).toEqual([
    ['update','entry'],
    ['update','new'],
  ]);
});


it('retains the first binding when writing a newly created book fails and is retried', async () => {
  const book = useWorldbookDraft({untitled:()=>'',fallbackName:()=>'Book',language:()=>'en'});
  book.createDraft();
  book.entries[0].content = 'First entry';
  api.create.mockResolvedValue('book');
  api.write.mockRejectedValueOnce(new Error('First write unavailable'));

  await expect(book.save('tok',{ bindRoleId: 'role' })).rejects.toThrow('First write unavailable');
  await book.save('tok',{ bindRoleId: 'role' });

  expect(api.create).toHaveBeenCalledTimes(1);
  expect(api.write).toHaveBeenCalledTimes(2);
  expect(api.write).toHaveBeenNthCalledWith(2,'book',expect.objectContaining({
    binding: { roleId: 'role' },
    entries: [expect.objectContaining({ op: 'create', content: 'First entry' })],
  }),'tok');
});

it('sends an empty content update for an already saved entry', async () => {
  const book = useWorldbookDraft({untitled:()=>'',fallbackName:()=>'',language:()=>'en'});
  await book.load('tok','book','Book');
  book.entries = [{ ...entry, content: '' }];
  await book.save('tok');

  expect(api.write).toHaveBeenCalledWith('book', expect.objectContaining({
    entries: [expect.objectContaining({ op: 'update', entryId: 'entry', content: '' })],
  }), 'tok');
});

const importedEntries = [{ name: 'Forest', content: 'Tall pines.', keywords: ['forest'], secondaryKeywords: [], isEnabled: true, isConstant: false }];

it('importReplacing case 1: replaces an unbound same-name worldbook instead of creating a duplicate', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card B', language: () => 'zh-Hant' });
  api.findByName.mockResolvedValueOnce({ worldbookId: 'wb-free', name: 'Eldoria', description: '', entryCount: 1, usedByCards: 0 });

  await book.importReplacing({ name: 'Eldoria', entries: importedEntries }, 'tok');

  expect(book.id).toBe('wb-free');
  expect(book.pending).toBe(false);
  expect(book.name).toBe('Eldoria');
  await book.save('tok', { bindRoleId: 'role-b' });
  expect(api.create).not.toHaveBeenCalled();
  expect(api.write).toHaveBeenCalledWith('wb-free', expect.objectContaining({
    binding: { roleId: 'role-b' },
    entries: [
      expect.objectContaining({ op: 'delete', entryId: 'entry' }),
      expect.objectContaining({ op: 'create', name: 'Forest' }),
    ],
  }), 'tok');
});

it('importReplacing case 1 (self-only): re-picks own exclusive book after release when usedByCards is 1', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card A', language: () => 'zh-Hant' });
  api.bindings.mockResolvedValueOnce([{ worldbookId: 'wb-own', name: 'Eldoria' }]);
  await book.loadBound('tok', 'role-a');
  book.release();
  api.findByName.mockResolvedValueOnce({ worldbookId: 'wb-own', name: 'Eldoria', description: '', entryCount: 1, usedByCards: 1 });

  await book.importReplacing({ name: 'Eldoria', entries: importedEntries }, 'tok');

  expect(book.id).toBe('wb-own');
  expect(book.pending).toBe(false);
});

it('importReplacing case 2: creates a new suffixed book when same-name book is bound to another card', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card B', language: () => 'zh-Hant' });
  api.findByName.mockResolvedValueOnce({ worldbookId: 'wb-card-a', name: 'Eldoria', description: '', entryCount: 1, usedByCards: 1 });
  api.mine.mockResolvedValueOnce([
    { worldbookId: 'wb-card-a', name: 'Eldoria', description: '', entryCount: 1, usedByCards: 1 },
    { worldbookId: 'wb-card-c', name: 'Eldoria (2)', description: '', entryCount: 1, usedByCards: 1 },
  ]);
  api.create.mockResolvedValueOnce('wb-card-b');

  await book.importReplacing({ name: 'Eldoria', entries: importedEntries }, 'tok');

  expect(book.id).toBe('');
  expect(book.pending).toBe(true);
  expect(book.name).toBe('Eldoria (3)');
  expect(api.entries).not.toHaveBeenCalled();

  await book.save('tok', { bindRoleId: 'role-b' });
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Eldoria (3)', language: 'zh-Hant' }), 'tok');
  expect(api.write).toHaveBeenCalledWith('wb-card-b', expect.objectContaining({ binding: { roleId: 'role-b' } }), 'tok');
  expect(api.write).not.toHaveBeenCalledWith('wb-card-a', expect.anything(), expect.anything());
});

it('importReplacing case 2 (shared self-book after release): creates a new book when usedByCards > 1', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card A', language: () => 'zh-Hant' });
  api.bindings.mockResolvedValueOnce([{ worldbookId: 'wb-shared', name: 'Eldoria' }]);
  await book.loadBound('tok', 'role-a');
  book.release();
  api.entries.mockClear();
  api.findByName.mockResolvedValueOnce({ worldbookId: 'wb-shared', name: 'Eldoria', description: '', entryCount: 1, usedByCards: 2 });

  await book.importReplacing({ name: 'Eldoria', entries: importedEntries }, 'tok');

  expect(book.id).toBe('');
  expect(book.pending).toBe(true);
  expect(book.name).toBe('Eldoria (2)');
  expect(api.entries).not.toHaveBeenCalled();
});

it('importReplacing case 2 (long emoji name): clamps suffixed name to <= 60 UTF-16 units without splitting emoji', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card B', language: () => 'zh-Hant' });
  const longEmojiName = `${'A'.repeat(55)}🌟🌟`;
  api.findByName.mockResolvedValueOnce({ worldbookId: 'wb-card-a', name: longEmojiName, description: '', entryCount: 1, usedByCards: 1 });

  await book.importReplacing({ name: longEmojiName, entries: importedEntries }, 'tok');

  expect(book.id).toBe('');
  expect(book.pending).toBe(true);
  expect(book.name.length).toBeLessThanOrEqual(60);
  expect(book.name).toBe(`${'A'.repeat(55)} (2)`);
  expect(book.name.isWellFormed()).toBe(true);
});

it('importReplacing case 3a: treats lookup failure as bound and creates a new book without overwriting', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card B', language: () => 'zh-Hant' });
  api.findByName.mockRejectedValueOnce(new Error('network error'));
  api.create.mockResolvedValueOnce('wb-new');

  await book.importReplacing({ name: 'Eldoria', entries: importedEntries }, 'tok');

  expect(book.id).toBe('');
  expect(book.pending).toBe(true);
  expect(book.name).toBe('Eldoria (2)');
  expect(api.entries).not.toHaveBeenCalled();

  await book.save('tok', { bindRoleId: 'role-b' });
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Eldoria (2)' }), 'tok');
});

it('importReplacing case 3b: treats missing usedByCards as bound and creates a new book without overwriting', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card B', language: () => 'zh-Hant' });
  api.findByName.mockResolvedValueOnce({ worldbookId: 'wb-legacy', name: 'Eldoria', description: '', entryCount: 1 });

  await book.importReplacing({ name: 'Eldoria', entries: importedEntries }, 'tok');

  expect(book.id).toBe('');
  expect(book.pending).toBe(true);
  expect(book.name).toBe('Eldoria (2)');
  expect(api.entries).not.toHaveBeenCalled();
});

it('importReplacing case 4: keeps replacing the currently held book without looking up by name', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card A', language: () => 'zh-Hant' });
  await book.load('tok', 'wb-held', 'Held Book');
  api.mine.mockClear();

  await book.importReplacing({ name: 'Eldoria', entries: importedEntries }, 'tok');

  expect(api.findByName).not.toHaveBeenCalled();
  expect(book.id).toBe('wb-held');
  expect(book.name).toBe('Held Book');
  await book.save('tok');
  expect(api.create).not.toHaveBeenCalled();
  expect(api.write).toHaveBeenCalledWith('wb-held', expect.objectContaining({
    entries: [
      expect.objectContaining({ op: 'delete', entryId: 'entry' }),
      expect.objectContaining({ op: 'create', name: 'Forest' }),
    ],
  }), 'tok');
});

it('importReplacing case 3a (60-unit name already ending in (2)): still produces a distinct fallback name', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card B', language: () => 'zh-Hant' });
  const existingSuffixed = `${'A'.repeat(56)} (2)`;
  api.findByName.mockRejectedValueOnce(new Error('network error'));

  await book.importReplacing({ name: existingSuffixed, entries: importedEntries }, 'tok');

  expect(book.id).toBe('');
  expect(book.pending).toBe(true);
  expect(book.name).toBe(`${'A'.repeat(56)} (3)`);
  expect(book.name).not.toBe(existingSuffixed);
});

it('importReplacing ignores stale lookup result if another book was picked while lookup was in flight', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card B', language: () => 'zh-Hant' });
  let resolveLookup!: (value: { worldbookId: string; name: string; description: string; entryCount: number; usedByCards: number } | null) => void;
  api.findByName.mockReturnValueOnce(new Promise((r) => { resolveLookup = r; }));

  const firstImport = book.importReplacing({ name: 'Eldoria', entries: importedEntries }, 'tok');
  await book.pick({ worldbookId: 'wb-picked', name: 'Picked Book', description: '', entryCount: 1 }, 'tok');
  resolveLookup({ worldbookId: 'wb-card-a', name: 'Eldoria', description: '', entryCount: 1, usedByCards: 1 });
  await firstImport;

  expect(book.id).toBe('wb-picked');
  expect(book.name).toBe('Picked Book');
  expect(book.entries).toEqual([entry]);
});

it('otherCards tracks shared usage across bound, bindPending, re-pick, save and pending states', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card A', language: () => 'zh-Hant' });
  expect(book.otherCards()).toBe(0);

  // Already bound to this card and 2 other cards (usedByCards = 3)
  api.bindings.mockResolvedValueOnce([{ worldbookId: 'wb-shared', name: '霧港世界觀' }]);
  api.mine.mockResolvedValueOnce([{ worldbookId: 'wb-shared', name: '霧港世界觀', description: '', entryCount: 1, visibility: 'private', usedByCards: 3 }]);
  await book.loadBound('tok', 'role-a');
  expect(book.otherCards()).toBe(2);

  // Sole card (usedByCards = 1)
  api.bindings.mockResolvedValueOnce([{ worldbookId: 'wb-sole', name: '獨佔書' }]);
  api.mine.mockResolvedValueOnce([{ worldbookId: 'wb-sole', name: '獨佔書', description: '', entryCount: 1, visibility: 'private', usedByCards: 1 }]);
  await book.loadBound('tok', 'role-a');
  expect(book.otherCards()).toBe(0);

  // Pick another shared book not yet bound to this card (bindPending = true, usedByCards = 2 -> otherCards = 2)
  book.release();
  await book.pick({ worldbookId: 'wb-other-shared', name: '共用書', description: '', entryCount: 1, visibility: 'private', usedByCards: 2 }, 'tok');
  expect(book.otherCards()).toBe(2);

  // Saving binds this card too, so usedByCards rises to 3 and otherCards remains 2
  await book.save('tok', { bindRoleId: 'role-a' });
  expect(book.bindPending).toBe(false);
  expect(book.otherCards()).toBe(2);

  // Releasing own shared book and re-picking it keeps otherCards at 2 (not 3)
  book.release();
  await book.pick({ worldbookId: 'wb-other-shared', name: '共用書', description: '', entryCount: 1, visibility: 'private', usedByCards: 3 }, 'tok');
  expect(book.otherCards()).toBe(2);
});

it('importAsNew detaches from a shared book, picks a free suffixed name, and unbinds the old book on save without patching it', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card A', language: () => 'zh-Hant' });
  api.bindings.mockResolvedValueOnce([{ worldbookId: 'wb-shared', name: '霧港世界觀' }]);
  api.mine.mockResolvedValueOnce([{ worldbookId: 'wb-shared', name: '霧港世界觀', description: '', entryCount: 1, visibility: 'private', usedByCards: 3 }]);
  await book.loadBound('tok', 'role-a');
  expect(book.otherCards()).toBe(2);

  api.mine.mockResolvedValueOnce([
    { worldbookId: 'wb-shared', name: '霧港世界觀', description: '', entryCount: 1, visibility: 'private', usedByCards: 3 },
    { worldbookId: 'wb-copy', name: '霧港世界觀 (2)', description: '', entryCount: 1, visibility: 'private', usedByCards: 1 },
  ]);
  api.create.mockResolvedValueOnce('wb-new');

  await book.importAsNew({ name: '', entries: importedEntries }, 'tok');

  expect(book.id).toBe('');
  expect(book.pending).toBe(true);
  expect(book.name).toBe('霧港世界觀 (3)');
  expect(book.otherCards()).toBe(0);
  expect(book.boundId).toBe('wb-shared');

  await book.save('tok', { bindRoleId: 'role-a' });
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ name: '霧港世界觀 (3)', language: 'zh-Hant' }), 'tok');
  expect(api.write).toHaveBeenCalledWith('wb-new', expect.objectContaining({ binding: { roleId: 'role-a' } }), 'tok');
  expect(api.write).not.toHaveBeenCalledWith('wb-shared', expect.anything(), expect.anything());
  expect(api.unbind).toHaveBeenCalledWith('wb-shared', 'role-a', 'tok');
  // 存檔後新建的獨占書 usedByCards 為 1、otherCards 必須仍為 0（不得雙重遞增誤報共用）
  expect(book.meta?.usedByCards).toBe(1);
  expect(book.otherCards()).toBe(0);
});

it('importAsNew detaches synchronously before name lookup resolves and save awaits resolved name', async () => {
  const book = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Card A', language: () => 'zh-Hant' });
  api.bindings.mockResolvedValueOnce([{ worldbookId: 'wb-shared', name: '霧港世界觀' }]);
  api.mine.mockResolvedValueOnce([{ worldbookId: 'wb-shared', name: '霧港世界觀', description: '', entryCount: 1, visibility: 'private', usedByCards: 3 }]);
  await book.loadBound('tok', 'role-a');

  let resolveMine!: (v: unknown[]) => void;
  api.mine.mockReturnValueOnce(new Promise((r) => { resolveMine = r; }));
  api.create.mockResolvedValueOnce('wb-new');

  const importing = book.importAsNew({ name: '', entries: importedEntries }, 'tok');
  // 尚未等網路回來，已立即脫離舊書、otherCards 歸零
  expect(book.id).toBe('');
  expect(book.pending).toBe(true);
  expect(book.otherCards()).toBe(0);
  expect(book.name).toBe('霧港世界觀 (2)');

  // 立刻按儲存：save 等定名查詢完成，絕不寫回 wb-shared
  const saving = book.save('tok', { bindRoleId: 'role-a' });
  resolveMine([
    { worldbookId: 'wb-shared', name: '霧港世界觀', description: '', entryCount: 1, visibility: 'private', usedByCards: 3 },
    { worldbookId: 'wb-copy', name: '霧港世界觀 (2)', description: '', entryCount: 1, visibility: 'private', usedByCards: 1 },
  ]);
  await Promise.all([importing, saving]);

  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ name: '霧港世界觀 (3)' }), 'tok');
  expect(api.write).not.toHaveBeenCalledWith('wb-shared', expect.anything(), expect.anything());
  expect(book.otherCards()).toBe(0);
});

it('memberBook picked from a shared book keeps otherCards accurate after save without bindRoleId', async () => {
  const member = useWorldbookDraft({ untitled: () => 'untitled', fallbackName: () => 'Ren', language: () => 'zh-Hant' });
  await member.pick({ worldbookId: 'wb-card-a', name: '共用書', description: '', entryCount: 1, visibility: 'private', usedByCards: 1 }, 'tok');
  expect(member.otherCards()).toBe(1);
  await member.save('tok');
  expect(member.bindPending).toBe(false);
  expect(member.otherCards()).toBe(1);
});
