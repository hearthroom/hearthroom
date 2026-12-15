import {HttpError} from './types';
import {d1ReadFailure} from './work-read-failures';

// Only constants may leave the Worker. Exception messages and causes can contain private data.
export function scheduledFailureKind(error:unknown){
 for(let cause=error,depth=0;cause instanceof Error&&depth<4;cause=cause.cause,depth++){
  if(/too many (?:api requests|subrequests|d1 queries)|subrequest limit/i.test(cause.message))return 'subrequest_limit';
  if(cause.name==='TimeoutError'||cause.name==='AbortError')return 'timeout';
 }
 if(error instanceof HttpError)return error.status===409?'conflict':error.status<500?'denied':'unavailable';
 const d1=d1ReadFailure(error);
 if(d1!=='d1_other'||(error instanceof Error&&/^D1[ _]/i.test(error.message)))return d1;
 return 'other';
}
