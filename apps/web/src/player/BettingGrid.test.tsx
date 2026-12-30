// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BettingGrid, type GridProps } from './BettingGrid';
import { ALL_SPOTS } from './roulette';

afterEach(cleanup);
const show = (p: Partial<GridProps> = {}) => {
  const onBet = vi.fn();
  render(<BettingGrid disabled={false} staged={() => 0n} placed={() => 0n} result={null} text={String} onBet={onBet} {...p} />);
  return onBet;
};

it('offers every spot as a button with a name, and says which one was chosen', () => {
  const onBet = show();
  expect(screen.getAllByRole('button')).toHaveLength(ALL_SPOTS.length);
  fireEvent.click(screen.getByRole('button', { name: 'Number 17, pays 35 to 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Split 1, 4, pays 17 to 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Red, pays 1 to 1' }));
  expect(onBet.mock.calls.flat()).toEqual(['straight:17', 'split:1-4', 'red']);
});
it('shows chips and the winning number', () => {
  show({ staged: (k) => (k === 'red' ? 5n : 0n), placed: (k) => (k === 'red' ? 20n : 0n), result: 17 });
  expect(screen.getByRole('button', { name: 'Red, pays 1 to 1. Your stake: 25' }).textContent).toContain('25');
  expect(screen.getByRole('button', { name: /^Number 17,/ }).className).toContain('hit');
});
it('takes no chips when betting is closed', () => {
  const onBet = show({ disabled: true });
  fireEvent.click(screen.getByRole('button', { name: /^Red,/ }));
  expect(onBet).not.toHaveBeenCalled();
});
