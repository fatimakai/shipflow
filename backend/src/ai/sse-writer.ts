import { HttpException, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';

export class SseWriter {
  constructor(private readonly response: Response) {}

  start(): void {
    this.response.status(HttpStatus.OK);
    this.response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    this.response.setHeader('Cache-Control', 'no-cache, no-transform');
    this.response.setHeader('Connection', 'keep-alive');
    // Ask reverse proxies not to buffer the stream.
    this.response.setHeader('X-Accel-Buffering', 'no');
    this.response.flushHeaders();
  }

  send(event: string, data: unknown): void {
    if (this.response.writableEnded || this.response.destroyed) return;
    this.response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  sendError(error: unknown): void {
    const statusCode =
      error instanceof HttpException
        ? error.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
    this.send('error', {
      statusCode,
      message:
        error instanceof HttpException
          ? error.message
          : 'An unexpected error occurred',
    });
  }

  end(): void {
    if (!this.response.writableEnded) this.response.end();
  }
}
