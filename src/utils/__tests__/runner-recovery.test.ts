import { getExistingRunnerAction } from '../runner-recovery';

describe('getExistingRunnerAction', () => {
    it('resumes a paused runner', () => {
        expect(getExistingRunnerAction(true, true)).toBe('resume');
    });

    it('resumes when the runner reports paused even if the UI running flag is stale', () => {
        expect(getExistingRunnerAction(false, true)).toBe('resume');
    });

    it('keeps an already-running runner instead of starting another', () => {
        expect(getExistingRunnerAction(true, false)).toBe('continue');
    });

    it('reports an unavailable runner rather than starting a fresh run', () => {
        expect(getExistingRunnerAction(false, false)).toBe('unavailable');
    });
});
