import {beforeEach, expect, it, vi} from 'vitest';
const {pointer, owned, card, platforms} = vi.hoisted(() => ({pointer:vi.fn(),owned:vi.fn(),card:vi.fn(),platforms:vi.fn()}));
vi.mock('../src/lib/library',()=>({libraryRequest:pointer}));
vi.mock('../src/lib/owned-history',()=>({fetchOwnedHistory:owned}));
vi.mock('../src/lib/api',()=>({fetchCard:card,fetchCardPlatforms:platforms,fetchReviewDetail:vi.fn()}));
vi.mock('../src/lib/distribution',()=>({copies:vi.fn()}));
import {resolvePlayCard} from '../src/lib/play-card';
beforeEach(()=>{
 vi.clearAllMocks();
 pointer.mockResolvedValue({cardNumber:100076,provider:'arkolink',roleId:'old'});
 owned.mockResolvedValue({conversationId:'conv',roleId:'old',title:'Saved title',canGenerate:false,reason:'author_private'});
 card.mockRejectedValue(new Error('private detail'));
});
it('opens owned private history before public card/platform reads and keeps its original version',async()=>{
 const result=await resolvePlayCard('100076','arkolink','zh',false,undefined,{id:'conv',token:'t'});
 expect(result).toMatchObject({number:'100076',roleId:'old',readOnly:true,conversationId:'conv',reason:'author_private'});
 expect(card).not.toHaveBeenCalled();expect(platforms).not.toHaveBeenCalled();
});
it('rejects a different card binding before inspecting provider history',async()=>{
 await expect(resolvePlayCard('100077','arkolink','zh',false,undefined,{id:'conv',token:'t'})).rejects.toThrow('conversation_card_mismatch');
 expect(owned).not.toHaveBeenCalled();
});
it('does not infer private from an unknown capability failure',async()=>{
 owned.mockRejectedValue(new Error('network'));
 await expect(resolvePlayCard('100076','arkolink','zh',false,undefined,{id:'conv',token:'t'})).rejects.toThrow('network');
 expect(card).not.toHaveBeenCalled();
});
it('preserves the community adult gate on an owned save whose new seal is denied', async () => {
 owned.mockRejectedValue(Object.assign(new Error('denied'), { status: 403 }));
 const gate = Object.assign(new Error('adult gate'), { status: 403, code: 'adult_content' });
 card.mockRejectedValue(gate);
 await expect(resolvePlayCard('100076','arkolink','en',false,undefined,{id:'conv',token:'t'})).rejects.toBe(gate);
 expect(platforms).not.toHaveBeenCalled();
});
it('validates the provider conversation and revision binding',async()=>{
 owned.mockResolvedValue({conversationId:'other',roleId:'new',canGenerate:false,reason:'author_private'});
 await expect(resolvePlayCard('100076','arkolink','zh',false,undefined,{id:'conv',token:'t'})).rejects.toThrow('conversation_card_mismatch');
});
it('keeps a qualified private player on the full playable bootstrap instead of read-only history',async()=>{
 owned.mockResolvedValue({conversationId:'conv',roleId:'old',title:'Saved title',canGenerate:true});
 card.mockResolvedValue({id:'100076',num:100076,provider:'arkolink',roleId:'retained-approved',status:'private',canInteract:false,listed:false});
 platforms.mockResolvedValue([{provider:'arkolink',roleId:'retained-approved',playable:true}]);
 const result=await resolvePlayCard('100076','arkolink','zh-Hant',false,undefined,{id:'conv',token:'t'});
 expect(result).toMatchObject({number:'100076',roleId:'retained-approved',card:{status:'private',canInteract:false,listed:false}});
 expect(result.readOnly).toBeUndefined();expect(result.conversationId).toBeUndefined();
 expect(result.resumeConversationId).toBe('conv');
});
it('opens the qualified private target for a new conversation from its card link',async()=>{
 card.mockResolvedValue({id:'100076',num:100076,provider:'arkolink',roleId:'played-source',status:'private',canInteract:false,listed:false});
 platforms.mockResolvedValue([{provider:'arkolink',roleId:'played-source',playable:true}]);
 const result=await resolvePlayCard('100076','arkolink','zh-Hant');
 expect(result.roleId).toBe('played-source');expect(result.readOnly).toBeUndefined();expect(owned).not.toHaveBeenCalled();
});
it('resumes the verified exact private revision after a gated community 404',async()=>{
 pointer.mockResolvedValue({cardNumber:100076,provider:'arkolink',roleId:'old',canResumeExact:true});
 owned.mockResolvedValue({conversationId:'conv',roleId:'old',canGenerate:true});
 card.mockRejectedValue(Object.assign(new Error('not found'),{status:404}));
 const result=await resolvePlayCard('100076','arkolink','en',false,undefined,{id:'conv',token:'t'});
 expect(result).toEqual({card:null,number:'100076',roleId:'old',resumeConversationId:'conv',pointerRoleId:'old'});
 expect(result.readOnly).toBeUndefined();
});
it.each([false,undefined])('does not bypass a missing or denied community exact-play gate (%s)',async canResumeExact=>{
 pointer.mockResolvedValue({cardNumber:100076,provider:'arkolink',roleId:'old',canResumeExact});
 owned.mockResolvedValue({conversationId:'conv',roleId:'old',canGenerate:true});
 card.mockRejectedValue(Object.assign(new Error('blocked'),{status:404}));
 await expect(resolvePlayCard('100076','arkolink','en',false,undefined,{id:'conv',token:'t'})).rejects.toThrow('blocked');
});
it('does not turn an unavailable community response into exact-version permission',async()=>{
 pointer.mockResolvedValue({cardNumber:100076,provider:'arkolink',roleId:'old',canResumeExact:true});
 owned.mockResolvedValue({conversationId:'conv',roleId:'old',canGenerate:true});
 card.mockRejectedValue(Object.assign(new Error('unavailable'),{status:503}));
 await expect(resolvePlayCard('100076','arkolink','en',false,undefined,{id:'conv',token:'t'})).rejects.toThrow('unavailable');
});

it('keeps the selected save when its playable card has a current approved revision', async () => {
 owned.mockResolvedValue({conversationId:'conv',roleId:'old',newSaveRoleId:'approved',canGenerate:false});
 card.mockResolvedValue({id:100076,num:100076,provider:'arkolink',status:'approved'});
 platforms.mockResolvedValue([{provider:'arkolink',roleId:'approved',playable:true}]);
 const result = await resolvePlayCard('100076','arkolink','en',false,undefined,{id:'conv',token:'t'});
 expect(result).toMatchObject({roleId:'approved',resumeConversationId:'conv'});
 expect(result.readOnly).toBeUndefined();
});

it('does not downgrade to the old seal when reading the current platform fails', async () => {
 owned.mockResolvedValue({conversationId:'conv',roleId:'old',canGenerate:true});
 card.mockResolvedValue({id:100076,num:100076,provider:'arkolink',status:'approved'});
 const failure = Object.assign(new Error('platform proof unavailable'),{status:503});
 platforms.mockRejectedValue(failure);
 await expect(resolvePlayCard('100076','arkolink','en',false,undefined,{id:'conv',token:'t'})).rejects.toBe(failure);
});

it.each(['pointer','owned'])('classifies a missing %s as an unavailable conversation before public reads',async location=>{
 const failure=Object.assign(new Error('not found'),{status:404});
 if(location==='pointer')pointer.mockRejectedValue(failure);else owned.mockRejectedValue(failure);
 await expect(resolvePlayCard('100076','arkolink','en',false,undefined,{id:'conv',token:'t'})).rejects.toMatchObject({name:'PlayConversationNotFound'});
 expect(card).not.toHaveBeenCalled();expect(platforms).not.toHaveBeenCalled();
});
it('preserves a transient pointer failure instead of classifying it as missing',async()=>{
 const failure=Object.assign(new Error('temporary'),{status:503});pointer.mockRejectedValue(failure);
 await expect(resolvePlayCard('100076','arkolink','en',false,undefined,{id:'conv',token:'t'})).rejects.toBe(failure);
});

it('resumes a suspended author save on its exact revision without selecting the playtest source',async()=>{
 pointer.mockResolvedValue({cardNumber:100076,provider:'arkolink',roleId:'old',canResumeExact:true,exactOnly:true});
 owned.mockResolvedValue({conversationId:'conv',roleId:'old',canGenerate:true});
 card.mockResolvedValue({id:100076,num:100076,provider:'arkolink',roleId:'source'});
 platforms.mockResolvedValue([{provider:'arkolink',roleId:'source',playable:true}]);
 const resume=()=>resolvePlayCard('100076','arkolink','en',false,undefined,{id:'conv',token:'t'});
 expect(await resume()).toMatchObject({card:null,roleId:'old',resumeConversationId:'conv'});
 expect(card).not.toHaveBeenCalled();expect(platforms).not.toHaveBeenCalled();
 pointer.mockResolvedValue({cardNumber:100076,provider:'arkolink',roleId:'old',canResumeExact:false,exactOnly:true});
 await expect(resume()).rejects.toThrow();
 owned.mockResolvedValue({conversationId:'conv',roleId:'old',canGenerate:false,reason:'restricted',newSaveRoleId:'other'});
 expect(await resume()).toMatchObject({readOnly:true,reason:'restricted'});
});
