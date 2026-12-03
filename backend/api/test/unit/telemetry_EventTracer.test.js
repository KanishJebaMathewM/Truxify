
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { spanFactoryMock, propagatorMock } = vi.hoisted(() => ({
  spanFactoryMock: {
    startEventPublishSpan: vi.fn(),
    recordError: vi.fn(),
    withSpan: vi.fn(async (_name, fn) => fn()),
  },
  propagatorMock: {
    injectIntoEventPayload: vi.fn((event) => ({
      ...event,
      injected: true,
    })),
    extractFromEventPayload: vi.fn(() => ({ parent: 'ctx' })),
  },
}));

vi.mock('@opentelemetry/api', () => ({
  context: {
    active: vi.fn(() => ({})),
    with: vi.fn((_ctx, fn) => fn()),
  },
  trace: {
    setSpan: vi.fn(() => ({})),
  },
  SpanStatusCode: {
    OK: 1,
    ERROR: 2,
  },
}));

vi.mock('../../src/core/telemetry/SpanFactory.js', () => ({
  default: spanFactoryMock,
  STANDARD_ATTRIBUTES: {
    EVENT_TYPE: 'event.type',
  },
}));

vi.mock('../../src/core/telemetry/ContextPropagator.js', () => ({
  ContextPropagator: propagatorMock,
}));

const { EventTracer } = await import(
  '../../src/core/telemetry/EventTracer.js'
);

const makeSpan = () => ({
  setStatus: vi.fn(),
  end: vi.fn(),
  setAttributes: vi.fn(),
  setAttribute: vi.fn(),
});

describe('EventTracer', () => {
  let span;

  beforeEach(() => {
    vi.clearAllMocks();
    span = makeSpan();
    spanFactoryMock.startEventPublishSpan.mockReturnValue(span);
  });

  describe('wrapPublish', () => {
    it('opens a publish span and injects trace context', () => {
      const publish = vi.fn(() => 'published');
      const bus = {};

      const event = {
        metadata: {
          eventType: 'order.created',
          source: 'orders',
          eventId: 'e-1',
        },
      };

      const result = EventTracer.wrapPublish(publish, bus)(
        event,
        'opts'
      );

      expect(result).toBe('published');

      expect(spanFactoryMock.startEventPublishSpan).toHaveBeenCalledWith(
        'order.created',
        { source: 'orders', eventId: 'e-1' }
      );

      expect(propagatorMock.injectIntoEventPayload).toHaveBeenCalledWith(
        event
      );

      expect(publish).toHaveBeenCalledWith(
        { ...event, injected: true },
        'opts',
        undefined
      );

      expect(publish.mock.contexts[0]).toBe(bus);
      expect(span.setStatus).toHaveBeenCalledWith({ code: 1 });
      expect(span.end).toHaveBeenCalledTimes(1);
    });

    it('takes event type from a string first argument', () => {
      const publish = vi.fn();

      EventTracer.wrapPublish(publish, {})(
        'trip.started',
        { metadata: { source: 'tracker' } }
      );

      expect(spanFactoryMock.startEventPublishSpan).toHaveBeenCalledWith(
        'trip.started',
        { source: 'tracker', eventId: null }
      );

      expect(propagatorMock.injectIntoEventPayload).not.toHaveBeenCalled();

      expect(publish).toHaveBeenCalledWith(
        'trip.started',
        { metadata: { source: 'tracker' } },
        undefined
      );
    });

    it('publishes without a span when no event type is available', () => {
      const publish = vi.fn(() => 'raw');

      const result = EventTracer.wrapPublish(publish, {})({
        payload: 1,
      });

      expect(result).toBe('raw');
      expect(spanFactoryMock.startEventPublishSpan).not.toHaveBeenCalled();
    });

    it('records errors, ends the span and rethrows when publish fails', () => {
      const error = new Error('broker down');
      const publish = vi.fn(() => {
        throw error;
      });

      expect(() =>
        EventTracer.wrapPublish(publish, {})('order.created')
      ).toThrow(error);

      expect(spanFactoryMock.recordError).toHaveBeenCalledWith(
        span,
        error
      );

      expect(span.end).toHaveBeenCalledTimes(1);
      expect(span.setStatus).not.toHaveBeenCalled();
    });
  });

  describe('wrapSubscribe', () => {
    it('runs the handler inside a subscribe span with parent context', async () => {
      async function onOrder(event) {
        return event.id;
      }

      const event = {
        id: 7,
        metadata: {
          traceContext: { traceparent: 'x' },
        },
      };

      await expect(
        EventTracer.wrapSubscribe('order.created', onOrder)(event)
      ).resolves.toBe(7);

      expect(
        propagatorMock.extractFromEventPayload
      ).toHaveBeenCalledWith(event);

      expect(spanFactoryMock.withSpan).toHaveBeenCalledWith(
        'event.subscribe.order.created',
        expect.any(Function),
        {
          attributes: {
            'event.type': 'order.created',
            'handler.name': 'onOrder',
          },
          parentContext: { parent: 'ctx' },
        }
      );
    });

    it('omits parentContext when no trace context is available', async () => {
      await EventTracer.wrapSubscribe('x', async () => 1)({});

      const options = spanFactoryMock.withSpan.mock.calls[0][2];

      expect(options).not.toHaveProperty('parentContext');
      expect(options.attributes['handler.name']).toBe('anonymous');
    });
  });

  describe('wrapEventHandler', () => {
    it('names the span after the handler and records event attributes', async () => {
      const handler = vi.fn(async () => 'done');

      const event = {
        metadata: {
          eventType: 'bid.placed',
          source: 'bids',
        },
      };

      await expect(
        EventTracer.wrapEventHandler('bidNotifier', handler)(event)
      ).resolves.toBe('done');

      expect(handler).toHaveBeenCalledWith(event);

      expect(spanFactoryMock.withSpan).toHaveBeenCalledWith(
        'event.handler.bidNotifier',
        expect.any(Function),
        {
          attributes: {
            'event.type': 'bid.placed',
            'handler.name': 'bidNotifier',
            'handler.source': 'bids',
          },
        }
      );
    });
  });

  describe('traceEventBus', () => {
    it('wraps publish and function subscribers', async () => {
      const publish = vi.fn();
      const on = vi.fn();

      const bus = { publish, on };

      expect(EventTracer.traceEventBus(bus)).toBe(bus);
      expect(bus.publish).not.toBe(publish);

      bus.publish('order.created');

      expect(publish).toHaveBeenCalledTimes(1);

      expect(
        spanFactoryMock.startEventPublishSpan
      ).toHaveBeenCalledWith(
        'order.created',
        expect.any(Object)
      );

      const handler = vi.fn(async () => 'handled');

      bus.on('order.created', handler);

      const wrapped = on.mock.calls[0][1];

      expect(wrapped).not.toBe(handler);

      await expect(wrapped({})).resolves.toBe('handled');
    });

    it('passes non-function subscribers through unchanged', () => {
      const publish = vi.fn();
      const on = vi.fn();

      const bus = { publish, on };

      EventTracer.traceEventBus(bus);

      bus.on('order.created', 'not-a-function');

      expect(on).toHaveBeenLastCalledWith(
        'order.created',
        'not-a-function'
      );
    });
  });
});
