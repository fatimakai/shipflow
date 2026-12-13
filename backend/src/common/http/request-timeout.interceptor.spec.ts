import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { RequestTimeoutException } from '@nestjs/common';
import { firstValueFrom, of } from 'rxjs';
import { delay } from 'rxjs/operators';
import { RequestTimeoutInterceptor } from './request-timeout.interceptor';
import { SkipRequestTimeout } from './skip-request-timeout.decorator';

class ExampleController {
  regular(): void {}

  @SkipRequestTimeout()
  streaming(): void {}
}

function contextFor(method: 'regular' | 'streaming'): ExecutionContext {
  return {
    getHandler: () =>
      Reflect.get(ExampleController.prototype, method) as unknown,
    getClass: () => ExampleController,
  } as unknown as ExecutionContext;
}

describe('RequestTimeoutInterceptor', () => {
  const context = contextFor('regular');

  it('passes responses completed within the configured limit', async () => {
    const interceptor = new RequestTimeoutInterceptor(50);
    const next = { handle: () => of('ok') } as CallHandler;

    await expect(
      firstValueFrom(interceptor.intercept(context, next)),
    ).resolves.toBe('ok');
  });

  it('returns a standard request-timeout exception for slow handlers', async () => {
    const interceptor = new RequestTimeoutInterceptor(5);
    const next = { handle: () => of('late').pipe(delay(25)) } as CallHandler;

    await expect(
      firstValueFrom(interceptor.intercept(context, next)),
    ).rejects.toBeInstanceOf(RequestTimeoutException);
  });

  it('does not time out handlers marked as streaming', async () => {
    const interceptor = new RequestTimeoutInterceptor(5);
    const next = { handle: () => of('late').pipe(delay(25)) } as CallHandler;

    await expect(
      firstValueFrom(interceptor.intercept(contextFor('streaming'), next)),
    ).resolves.toBe('late');
  });
});
