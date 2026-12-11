import { beforeEach, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({entries:vi.fn(), bindings:vi.fn(), mine:vi.fn(), write:vi.fn(), unbind:vi.fn(), create:vi.fn()}));
vi.mock('../src/lib/api', async original => ({...await original<typeof import('../src/lib/api')>(),fetchWorldbookEntries:api.entries,fetchRoleWorldbooks:api.bindings,fetchMyWorldbooks:api.mine,patchWorldbookDocument:api.write,unbindWorldbook:api.unbind,createWorldbook:api.create,findWorldbookByName:async()=>null}));
import { useWorldbookDraft } from '../src/lib/worldbook-draft';
const entry = {entryId:'entry',name:'Secret',content:'Reveal later.',keywords:['reveal'],secondaryKeywords:[],isEnabled:true,isConstant:false,semanticRecall:false};
beforeEach(() => {
  vi.resetAllMocks();
  api.entries.mockImplementation(async()=>structuredClone([entry]));api.bindings.mockResolvedValue([{worldbookId:'book',name:'Book'}]);api.mine.mockResolvedValue([]);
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
