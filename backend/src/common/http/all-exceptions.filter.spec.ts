import { BadGatewayException, type ArgumentsHost } from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';

function hostFor(response: Record<string, unknown>): ArgumentsHost {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ originalUrl: '/x', method: 'POST' }),
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
}

describe('AllExceptionsFilter', () => {
  it('writes a JSON error before a response has started', () => {
    const json = jest.fn();
    const response = { headersSent: false, status: jest.fn(() => ({ json })) };

    new AllExceptionsFilter().catch(
      new BadGatewayException('upstream'),
      hostFor(response),
    );

    expect(response.status).toHaveBeenCalledWith(502);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 502, message: 'upstream' }),
    );
  });

  it('only ends the stream once headers have been sent', () => {
    const end = jest.fn();
    const response = {
      headersSent: true,
      writableEnded: false,
      status: jest.fn(),
      end,
    };

    new AllExceptionsFilter().catch(
      new BadGatewayException('upstream'),
      hostFor(response),
    );

    expect(response.status).not.toHaveBeenCalled();
    expect(end).toHaveBeenCalledTimes(1);
  });
});
