import { expect, it, vi } from 'vitest';
import { Stage } from '../look/parts';
import type { MasterVault } from '../masterVault';
import type { PhoneRecord } from '../record';
import { StoreRefused, type StoreClient } from '../store';
import { HostJoinError } from '../hostJoin';
import { addOnPhone, joinProblem } from './addOnPhone';

async function open(master: boolean) {
  const root = document.createElement('main');
  const vault = { load: vi.fn(async () => master ? { scid: 'example' } : undefined) };
  await addOnPhone(new Stage(root), vault as unknown as MasterVault, {} as PhoneRecord, {} as StoreClient);
  return root;
}

it('does not offer a linked browser a join form', async () => {
  const root = await open(false);
  expect(root.querySelector('form')).toBeNull();
  expect(root.textContent).toContain('master key');
});

it('does not take an address or consent from the QR URL', async () => {
  history.replaceState(null, '', '/connect?host=evil.example#add');
  try {
    const root = await open(true);
    const input = root.querySelector('input')!;
    expect(input.value).toBe('');
    input.value = 'home.example';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(root.textContent).toContain('https://home.example');
    expect(root.textContent).toContain('can’t check that no other page covers');
    expect(root.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false);
  } finally {
    history.replaceState(null, '', '/');
  }
});

it('distinguishes a timeout, a refused write and a late failure without echoing private data', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const sensitive = 'https://private.example/?key=sensitive';
    const unreachable = joinProblem('contact', new Error(sensitive));
    expect(unreachable).toContain('Couldn’t reach');
    expect(unreachable).not.toContain(sensitive);
    expect(joinProblem('claim', new HostJoinError('The host didn’t answer in time. Try again.'))).toContain('answer in time');
    expect(joinProblem('save', new StoreRefused('log', 409, sensitive))).toContain('change was refused');
    expect(joinProblem('finish', new Error(sensitive))).toContain('change was saved');
    expect(warn).toHaveBeenCalledWith('Phone join failed', 'save', 'write refused');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('sensitive');
  } finally {
    warn.mockRestore();
  }
});
