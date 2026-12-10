import {shallowReactive} from 'vue';
import { providerReceiptStorage } from './provider-compatibility';
import type {ProviderId} from './provider';

const pending=shallowReactive(new Set<string>());
export const publicationOperationStorage=(_provider:ProviderId,roleId:string)=>
  providerReceiptStorage(namespace=>`hearthroom:publication:${namespace}:${roleId}`, [':consent']);
export function notePublicationOperation(key:string,exists:boolean):void{
 if(exists)pending.add(key);else pending.delete(key);
}
/** A persisted operation can outlive the dialog and the tab. Reading it here
 * enables the existing edit/save recovery path without a fabricated draft edit. */
export function hasPublicationOperation(provider:ProviderId,roleId:string):boolean{
 const storage=publicationOperationStorage(provider,roleId);
 return pending.has(storage.key)||!!storage.read();
}
