import { afterEach, describe, expect, it, vi } from 'vitest';
import { SukiPet, type PetOptions } from '../src/pet/pet-ui';
let pet: SukiPet;
afterEach(() => { pet?.stop(); vi.restoreAllMocks(); });
it('suppresses unverified list-end events without consuming the later successful event', () => {
  let allowed = false;
  pet = new SukiPet({ base: '', skin: 'day', label: 'Suki', height: 220, line: key => key, canListEnd: () => allowed } as PetOptions);
  const act = vi.spyOn(pet as unknown as { act: (...args: unknown[]) => void }, 'act').mockImplementation(() => {});
  pet.on({ type: 'listEnd' }); expect(act).not.toHaveBeenCalled();
  allowed = true; pet.on({ type: 'listEnd' }); expect(act).toHaveBeenCalledTimes(1);
});
it('drops queued list-end speech when the list starts loading or fails before speech can run', () => {
  let allowed = true;
  pet = new SukiPet({ base: '', skin: 'day', label: 'Suki', height: 220, line: key => key, canListEnd: () => allowed } as PetOptions);
  const queued: unknown[] = [];
  const act = vi.spyOn(pet as unknown as { act: (value: unknown) => void }, 'act').mockImplementation(value => { queued.push(value); });
  pet.on({ type: 'listEnd' }); act.mockRestore(); allowed = false;
  (pet as unknown as { driver: { state: { talking: boolean } } }).driver = { state: { talking: false } };
  const speak = vi.spyOn(pet as unknown as { speak: (...args: unknown[]) => void }, 'speak').mockImplementation(() => {});
  (pet as unknown as { act: (value: unknown) => void }).act(queued[0]);
  expect(speak).not.toHaveBeenCalled();
});

it('does not carry a list-end condition into unrelated direct speech', () => {
  pet = new SukiPet({ base: '', skin: 'day', label: 'Suki', height: 220, line: key => key } as PetOptions);
  const internals = pet as unknown as { bubbleCondition: (() => boolean) | undefined; speak: (text: string) => void; fitPopups: () => void };
  internals.bubbleCondition = () => false;
  vi.spyOn(internals, 'fitPopups').mockImplementation(() => {});
  internals.speak('Zzz…');
  expect(internals.bubbleCondition).toBeUndefined();
});
it('skips an invalid queued list-end and continues with the next notification after a menu closes', () => {
  vi.useFakeTimers();
  try {
    pet = new SukiPet({ base: '', skin: 'day', label: 'Suki', height: 220, line: key => key } as PetOptions);
    const internals = pet as unknown as { queue: unknown[]; menuEl: HTMLElement; driver: { state: { talking: boolean } }; closeMenu: () => void; speak: (...args: unknown[]) => void };
    internals.queue = [{ say: 'old listEnd', showIf: () => false }, { say: 'notification' }];
    internals.menuEl.hidden = false;
    internals.driver = { state: { talking: false } };
    const speak = vi.spyOn(internals, 'speak').mockImplementation(() => {});
    internals.closeMenu(); vi.advanceTimersByTime(401);
    expect(speak).toHaveBeenCalledWith('notification', undefined, undefined, undefined);
    expect(internals.queue).toHaveLength(0);
  } finally { vi.useRealTimers(); }
});

it('invalidates automatic speech carried into a quiet reading page and does not queue another automatic line there',()=>{
  let reading=false;
  pet=new SukiPet({base:'',skin:'day',label:'Suki',height:220,line:key=>key,quietReading:()=>reading} as PetOptions);
  const p=pet as unknown as {driver:{state:{talking:boolean}};speak:(text:string,ms?:number,action?:unknown,showIf?:()=>boolean)=>void;act:(value:{say:string})=>void};
  p.driver={state:{talking:false}};
  const speak=vi.spyOn(p,'speak').mockImplementation(()=>{});
  p.act({say:'A line from the previous page'});
  const condition=speak.mock.calls[0][3];expect(condition?.()).toBe(true);
  reading=true;expect(condition?.()).toBe(false);
  p.act({say:'A delayed daily line'});expect(speak).toHaveBeenCalledTimes(1);
});

it('keeps direct idle/sleep speech quiet while retaining an explicit requested line',()=>{
  let reading=true;
  pet=new SukiPet({base:'',skin:'day',label:'Suki',height:220,line:key=>key,quietReading:()=>reading} as PetOptions);
  const p=pet as unknown as {driver:{state:{talking:boolean}};bubble:HTMLElement;bubbleCondition?:()=>boolean;speak:(text:string)=>void;fitPopups:()=>void};
  p.driver={state:{talking:false}};vi.spyOn(p,'fitPopups').mockImplementation(()=>{});
  p.speak('sleepy');expect(p.bubble.hidden).toBe(true);
  reading=false;p.speak('Zzz…');expect(p.bubble.hidden).toBe(false);
  reading=true;expect(p.bubbleCondition?.()).toBe(false);
  pet.say('An explicitly requested explanation');expect(p.bubble.textContent).toBe('An explicitly requested explanation');expect(p.bubbleCondition?.()).toBe(true);
});

describe('scroll-triggered listEnd', () => {
  const originalScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
  const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
  const originalScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY');
  let height = 900;
  let vh = 900;
  let y = 0;

  const setupViewport = () => {
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => vh });
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y });
  };

  afterEach(() => {
    delete (document.documentElement as Partial<HTMLElement>).scrollHeight;
    if (originalScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originalScrollHeight);
    if (originalInnerHeight) Object.defineProperty(window, 'innerHeight', originalInnerHeight);
    if (originalScrollY) Object.defineProperty(window, 'scrollY', originalScrollY);
  });

  const makeBoundPet = (opts: Partial<PetOptions> = {}) => {
    pet = new SukiPet({ base: '', skin: 'day', label: 'Suki', height: 220, line: key => key, ...opts } as PetOptions);
    const p = pet as unknown as {
      rig: { kick: () => void };
      driver: { state: { talking: boolean } };
      bind: () => void;
      fitPopups: () => void;
      bubble: HTMLElement;
      bubbleCondition?: () => boolean;
      bubbleUntil: number;
      queue: { say?: string; showIf?: () => boolean }[];
      drainQueue: () => void;
    };
    p.rig = { kick: () => {} };
    p.driver = { state: { talking: false } };
    vi.spyOn(p, 'fitPopups').mockImplementation(() => {});
    p.bind();
    return p;
  };

  it('does not say listEnd at the top of a short or loading page, or when clamped back to top', () => {
    height = 700; vh = 900; y = 0;
    setupViewport();
    const p = makeBoundPet();
    const speak = vi.spyOn(p as unknown as { speak: (...args: unknown[]) => boolean }, 'speak');

    // Short / skeleton page at top
    window.dispatchEvent(new Event('scroll'));
    expect(speak).not.toHaveBeenCalled();

    // Slightly taller than viewport (below scrollable threshold)
    height = 960; y = 60;
    window.dispatchEvent(new Event('scroll'));
    expect(speak).not.toHaveBeenCalled();

    // Tall page scrolled mid-way, then clamped back to top on route change
    height = 3000; y = 600;
    window.dispatchEvent(new Event('scroll'));
    height = 700; y = 0;
    window.dispatchEvent(new Event('scroll'));
    expect(speak).not.toHaveBeenCalled();
  });

  it('says listEnd only after scrolling down to the bottom of a long page, and hides if scrolled back to top', () => {
    height = 3000; vh = 900; y = 0;
    setupViewport();
    const p = makeBoundPet();

    y = 1200;
    window.dispatchEvent(new Event('scroll'));
    expect(p.bubble.hidden).toBe(true);

    y = 2100;
    window.dispatchEvent(new Event('scroll'));
    expect(p.bubble.hidden).toBe(false);
    expect(p.bubble.textContent).toBe('listEnd');
    expect(p.bubbleCondition?.()).toBe(true);

    // Scrolling back to top invalidates the active listEnd bubble
    y = 0;
    expect(p.bubbleCondition?.()).toBe(false);
  });

  it('skips a queued listEnd if the reader returns to the top, and still triggers once they actually reach the bottom again', () => {
    height = 3000; vh = 900; y = 0;
    setupViewport();
    const p = makeBoundPet();
    // Pretend Suki is currently speaking another bubble so listEnd queues
    p.bubble.hidden = false;
    p.bubbleUntil = performance.now() + 5000;

    y = 2100;
    window.dispatchEvent(new Event('scroll'));
    expect(p.queue).toHaveLength(1);

    // User scrolls back to the top before the previous bubble finishes
    y = 0;
    window.dispatchEvent(new Event('scroll'));
    p.bubble.hidden = true;
    p.bubbleUntil = 0;
    p.drainQueue();
    expect(p.bubble.hidden).toBe(true);

    // Later, user scrolls down to the bottom again: listEnd was not consumed and fires now
    y = 2100;
    window.dispatchEvent(new Event('scroll'));
    expect(p.bubble.hidden).toBe(false);
    expect(p.bubble.textContent).toBe('listEnd');
  });

  it('resets scroll listEnd state across route changes', () => {
    height = 3000; vh = 900; y = 0;
    setupViewport();
    const p = makeBoundPet();

    y = 2100;
    window.dispatchEvent(new Event('scroll'));
    expect(p.bubble.textContent).toBe('listEnd');

    // Navigate to another article at top
    y = 0;
    p.bubble.hidden = true;
    p.bubbleUntil = 0;
    (pet as unknown as { resetPageScroll: () => void }).resetPageScroll();

    // Reaching the bottom of the new article triggers listEnd again
    y = 2100;
    window.dispatchEvent(new Event('scroll'));
    expect(p.bubble.hidden).toBe(false);
    expect(p.bubble.textContent).toBe('listEnd');
  });

  it('does not trigger listEnd when starting already at the bottom and scrolling up', () => {
    height = 3000; vh = 900; y = 2100;
    setupViewport();
    const p = makeBoundPet();
    const speak = vi.spyOn(p as unknown as { speak: (...args: unknown[]) => boolean }, 'speak');

    y = 2098;
    window.dispatchEvent(new Event('scroll'));
    expect(speak).not.toHaveBeenCalled();
  });
});
