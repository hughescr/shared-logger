import type http from 'node:http';
import { Writable } from 'node:stream';
import { inspect, types, type InspectOptions } from 'node:util';
import _ from 'lodash';
import { DateTime, IANAZone } from 'luxon';
import morgan from 'morgan';
import winston from 'winston';

// Helper to build ANSI escape sequence from color codes
const ansiEscape = (code: number): string => `\u001B[${code}m`;

// ANSI color codes derived from Node.js built-in util.inspect.colors
const ANSI = {
    codes: {
        RED:    inspect.colors.red[0],      // Error (5xx)
        GREEN:  inspect.colors.green[0],    // Success (2xx)
        YELLOW: inspect.colors.yellow[0],   // Client error (4xx)
        CYAN:   inspect.colors.cyan[0],     // Redirect (3xx)
    },
    GRAY:  ansiEscape(inspect.colors.gray[0]),
    RESET: ansiEscape(inspect.colors.reset[0]),
} as const;

interface ExpressRequest extends http.IncomingMessage {
    route?: { path: string }
    user?:  { _id: string }
}

interface ExpressResponse extends http.ServerResponse {
    _header?: string
}

/**
 * Flexible log method that accepts multiple argument patterns:
 * - Multiple strings: joined with spaces to form the message
 * - Single object: logged directly as the message
 * - String(s) + metadata: strings joined as message, remaining args as metadata
 */
interface FlexibleLogMethod {
    (...messages: string[]): winston.Logger
    (message: string, meta: Record<string, unknown>): winston.Logger
    (obj: Record<string, unknown>): winston.Logger
    (...args: unknown[]): winston.Logger
}

type OverriddenLogMethods = 'info' | 'warn' | 'error' | 'debug';

interface Logger extends Omit<winston.Logger, OverriddenLogMethods> {
    info:             FlexibleLogMethod
    warn:             FlexibleLogMethod
    error:            FlexibleLogMethod
    debug:            FlexibleLogMethod
    restoreConsole:   () => void
    interceptConsole: () => void
    morganStream:     Writable
    json:             (data: Record<string, unknown>) => winston.Logger
}

let orig_console: Record<string, (...args: unknown[]) => void> | null = null;

const DEFAULT_TIMEZONE = 'UTC';

/**
 * Current timezone for log timestamps. Defaults to 'UTC'.
 * @internal
 */
let currentTimezone: string = DEFAULT_TIMEZONE;

/**
 * Get the current timezone used for log timestamps.
 * @returns The current IANA timezone identifier (e.g., 'UTC', 'America/Los_Angeles')
 */
export function getTimezone(): string {
    return currentTimezone;
}

/**
 * Set the timezone used for log timestamps.
 * @param tz - An IANA timezone identifier (e.g., 'America/New_York', 'Europe/London')
 * @throws {Error} If the provided timezone is not a valid IANA timezone identifier
 */
export function setTimezone(tz: string): void {
    if(!IANAZone.isValidZone(tz)) {
        throw new Error(`Invalid timezone: '${tz}'. Must be a valid IANA timezone identifier.`);
    }
    currentTimezone = tz;
}

/**
 * Reset the timezone to the default UTC.
 */
export function resetTimezone(): void {
    currentTimezone = DEFAULT_TIMEZONE;
}

function LUXON_FORMAT_NOW(): string {
    // toISO() only returns null for invalid DateTime, but DateTime.now() is always valid and we validate timezone
    return DateTime.now().setZone(currentTimezone).toISO()!;
}

/** The constructor of an error class, for {@link setTrustedErrorClasses}. */
export type ErrorClass = abstract new (...args: never[]) => Error;

/**
 * The classes from {@link setTrustedErrorClasses}, or null while the application has not called it.
 * @internal
 */
let trustedErrorClasses: readonly ErrorClass[] | null = null;

/**
 * Turn on the strict form of error printing: an error shows only its name, its `code` and its
 * numeric `status` or `statusCode`, because its other text can hold private data. An error of one of the
 * given classes, or of a subclass, also shows its message and its own fields (its context), but never its
 * stack. An error inside such a field, and an error that is the `cause` of another, follow the same rules.
 *
 * Without this call an error shows its name and code, those of its cause, and all that JSON shows of it
 * (its own fields, or the result of its `toJSON()`).
 *
 * @param classes - The error classes whose messages the application writes itself; subclasses are included.
 * An empty list trusts none. `Error` trusts every error.
 * @throws {TypeError} If an item is not an error class
 *
 * @example
 * ```typescript
 * setTrustedErrorClasses([MyAppError]);
 * logger.error('Sync failed', new MyAppError('No calendar chosen'));
 * // Sync failed {"error":{"name":"MyAppError","message":"No calendar chosen"}}
 * logger.error('Sync failed', new TypeError('text of other software'));
 * // Sync failed {"error":{"name":"TypeError"}}
 * ```
 *
 * @remarks
 * The logger cannot recognise private text in a string: pass the error itself, not `error.message`.
 */
export function setTrustedErrorClasses(classes: readonly ErrorClass[]): void {
    _.forEach(classes, (item: unknown, index) => {
        if(item !== Error && !(_.isFunction(item) && _.isError(item.prototype))) {
            throw new TypeError(`setTrustedErrorClasses: item ${index} is not an error class`);
        }
    });
    trustedErrorClasses = [...classes];
}

/**
 * Go back to the form of error printing that is used before {@link setTrustedErrorClasses} is called.
 */
export function resetTrustedErrorClasses(): void {
    trustedErrorClasses = null;
}

// Marks for what the log cannot show
const UNSERIALIZABLE = '[Unserializable]';
const UNREADABLE = '[Unreadable]';
const CIRCULAR = '[Circular]';
const TRUNCATED = '[Truncated]';

/** Longest name or code of an error. */
const MAX_ERROR_LABEL = 100;
/** Longest message of an error in the strict form. */
const MAX_ERROR_MESSAGE = 1000;
/** Most errors shown of one AggregateError. */
const MAX_AGGREGATED = 10;
/** Most causes shown below one error. */
const MAX_CAUSES = 16;
/** Most objects copied after the first value that JSON cannot hold. */
const MAX_OBJECTS = 1000;

function truncate(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max)}…[truncated]` : text;
}

function isErrorValue(value: unknown): value is Error {
    try {
        // Not _.isError(): it also accepts other objects with a name and a message
        // eslint-disable-next-line typescript/no-deprecated -- its replacement, Error.isError(), is missing in the older Node.js versions that this package supports
        return types.isNativeError(value) || value instanceof Error;
    } catch{
        return false; // a proxy threw
    }
}

/** Read one field; a getter that throws gives a mark. */
function readField(source: object, key: string): unknown {
    try {
        return (source as Record<string, unknown>)[key];
    } catch{
        return UNREADABLE;
    }
}

function readFields(source: object): Record<string, unknown> {
    const keys = _.keys(source);
    return Object.fromEntries(_.map(keys, key => [key, readField(source, key)]));
}

/** What every error shows: values that do not hold text of a mail, a calendar or a response. */
function identityOf(error: Error): Record<string, unknown> {
    const [name, code, status, statusCode] = _.map(['name', 'code', 'status', 'statusCode'], key => readField(error, key));
    return {
        name: _.isString(name) && name ? truncate(name, MAX_ERROR_LABEL) : 'Error',
        ...(_.isString(code) && { code: truncate(code, MAX_ERROR_LABEL) }),
        ...(_.isFinite(code) && { code }),
        ...(_.isFinite(status) && { status }),
        ...(_.isFinite(statusCode) && { statusCode }),
    };
}

/** The errors in an AggregateError; other values can be private text, so only their type is shown. */
function aggregatedErrors(error: Error, show: (nested: Error) => unknown): Record<string, unknown> {
    const errors = error instanceof AggregateError && readField(error, 'errors');
    if(!_.isArray(errors)) {
        return {};
    }
    const shown = _.map(errors.slice(0, MAX_AGGREGATED), item => (isErrorValue(item) ? show(item) : `[${typeof item}]`));
    if(errors.length > MAX_AGGREGATED) {
        shown.push(`[${errors.length - MAX_AGGREGATED} more]`);
    }
    return { errors: shown };
}

/** What JSON shows instead of a value: the result of its toJSON(), if it has one. */
function callToJson(value: unknown, key?: string): unknown {
    return _.isFunction(_.get(value as Record<string, unknown>, 'toJSON')) ? _.invoke(value, 'toJSON', key) : value;
}

/**
 * Copy a value into plain data that JSON can hold, with its errors described and marks for what cannot be
 * shown. The copy of a value without an error is of no use: JSON.stringify() must see the value itself.
 */
function toPlain(root: unknown): { copy: unknown, hasError: boolean } {
    let hasError = false;
    let remaining = Infinity;

    // JSON.stringify() fails on such a value, so a limit from here on takes nothing away from the log
    function mark(text: string): string {
        remaining = Math.min(remaining, MAX_OBJECTS);
        return text;
    }

    // What is left out can hold an error, so the strict form must not use the original
    function leaveOut(text: string): string {
        hasError ||= trustedErrorClasses !== null;
        return mark(text);
    }

    function copyFields(source: object, path: unknown[]): object {
        const keys = _.keys(source);
        const fields = _.map(keys, key => [key, copyValue(readField(source, key), path, key)] as const);
        return _.isArray(source) ? _.map(fields, ([, field]) => field) : Object.fromEntries(fields);
    }

    /** `nesting` counts the errors of which this one is the cause or a member. */
    function copyError(error: Error, path: unknown[], nesting: number): object {
        hasError = true;
        const inner = [...path, error];
        const showNested = (nested: Error): unknown => {
            if(_.includes(inner, nested)) {
                return CIRCULAR;
            }
            return nesting < MAX_CAUSES ? copyError(nested, inner, nesting + 1) : TRUNCATED;
        };
        const cause = readField(error, 'cause');
        const shown = {
            ...identityOf(error),
            ...(isErrorValue(cause) && { cause: showNested(cause) }),
            ...(nesting === 0 && aggregatedErrors(error, showNested)),
        };
        if(trustedErrorClasses) {
            return _.some(trustedErrorClasses, trusted => error instanceof trusted)
                ? {
                    ...shown,
                    message: truncate(String(readField(error, 'message')), MAX_ERROR_MESSAGE),
                    ..._.omit(copyFields(error, inner), ['message', 'stack', 'cause']),
                }
                : shown;
        }
        if(nesting > 0) {
            return shown;
        }
        // What JSON shows of the error: its own fields, or the result of its toJSON(). _.attempt() returns what that throws
        const result: unknown = _.attempt(callToJson, error);
        const json = isErrorValue(result) ? error : result;
        const fields = _.isObject(json) && !_.isArray(json) ? copyFields(json, inner) : { toJSON: json };
        return { ...shown, ..._.omitBy(fields, field => _.isUndefined(field)) };
    }

    function copyValue(value: unknown, path: unknown[], key?: string): unknown {
        if(_.includes(path, value)) { // the path holds only objects
            return mark(CIRCULAR);
        }
        try {
            const shown = isErrorValue(value) ? value : callToJson(value, key);
            if(isErrorValue(shown)) {
                return copyError(shown, path, 0);
            }
            if(trustedErrorClasses && shown !== value) {
                copyFields(value as object, [...path, value]); // finds an error that toJSON() does not show, but a transport can
            }
            if(typeof shown === 'bigint') {
                return mark(String(shown));
            }
            if(typeof shown === 'function') {
                return undefined; // as in JSON
            }
            if(!_.isObject(shown) || _.isString(shown) || _.isNumber(shown) || _.isBoolean(shown)) {
                return shown;
            }
            if(remaining-- > 0) {
                return copyFields(shown, [...path, value]);
            }
            return leaveOut(TRUNCATED);
        } catch{
            return leaveOut(UNREADABLE);
        }
    }

    // Stryker disable next-line ArrayDeclaration: A path with a string in it is the same, because it is compared with objects
    return { copy: copyValue(root, []), hasError };
}

/** In the strict form, replace a value that is or holds an error by a copy that the log may show. */
function protect(value: unknown): unknown {
    if(!trustedErrorClasses) {
        return value;
    }
    const { copy, hasError } = toPlain(value);
    return hasError ? copy : value;
}

/** JSON of any value, with its errors described. */
function safeStringify(value: unknown): string {
    const { copy, hasError } = toPlain(value);
    try {
        return JSON.stringify(hasError ? copy : value);
    } catch{
        return UNSERIALIZABLE;
    }
}

type Entry = winston.Logform.TransformableInfo;

/** In the strict form, take private text out of a log entry. An entry without an error stays as it is. */
function protectEntry(info: Entry): Entry {
    // The objects after the text are metadata too. Winston would format an error in them into a placeholder
    const [objects, others] = _.partition(info[Symbol.for('splat')] as object[], arg => _.isPlainObject(arg));
    const metadata = _.map(objects, readFields);
    const merged = _.omit(_.assign({}, info, ...metadata) as Entry, 'toJSON');
    const entry = protect(merged) as Entry;
    const splat = protect(others);
    return entry === merged && splat === others
        ? info
        : { ...entry, [Symbol.for('level')]: info[Symbol.for('level')], [Symbol.for('splat')]: splat };
}

const jsonFormat = winston.format.json();

/**
 * The format of the logger itself: each log entry passes here before any transport gets it. It also makes the
 * JSON for transports without a format of their own, as Winston does by default.
 */
const entryFormat = winston.format((info) => {
    const entry = protectEntry(info);
    try {
        return jsonFormat.transform(entry, jsonFormat.options);
    } catch{
        entry[Symbol.for('message')] = UNSERIALIZABLE; // a getter threw
        return entry;
    }
});

/**
 * Log level constant for messages without timestamp/level prefix.
 * Useful for streaming output like Morgan access logs.
 */
const noprefix = 'noprefix';

const baseLogger: Logger = winston.createLogger({
    levels: {
        error:      0,
        warn:       1,
        info:       2,
        [noprefix]: 2,
        debug:      3,
    },
    level:      'debug',
    format:     entryFormat(),
    transports: [
        new winston.transports.Console({
            stderrLevels: ['error', 'debug'],
            format:       winston.format.combine(
                winston.format.timestamp({ format: LUXON_FORMAT_NOW }),
                winston.format.splat(),
                winston.format.printf(({ timestamp, level, message, ...meta }: { timestamp?: string, level: string, message?: unknown, [key: string]: unknown }) => {
                    let formattedMessage: string;
                    if(message !== undefined && message !== null && _.isPlainObject(message)) {
                        formattedMessage = safeStringify(message);
                    } else if(message !== undefined && message !== null) {
                        formattedMessage = _.isString(message) ? message : safeStringify(message);
                    } else {
                        formattedMessage = '';
                    }

                    if(level === noprefix) {
                        return _.trim(formattedMessage);
                    }

                    const messageStr = formattedMessage ? ` ${formattedMessage}` : '';
                    const metaStr = _.size(meta) ? ` ${safeStringify(meta)}` : '';
                    return `[${timestamp ?? ''}] [${_.toUpper(level)}]${messageStr}${metaStr}`;
                })
            ),
        }),
    ],
}) as unknown as Logger;

/** Merge the arguments after the message into one object. */
function toMetadata(args: unknown[]): Record<string, unknown> {
    // The first error gets the key 'error', unless an object uses that key; other values get their position
    const isKeyUsed = _.some(args, arg => _.isPlainObject(arg) && 'error' in (arg as object));
    const errorIndex = isKeyUsed ? -1 : _.findIndex(args, isErrorValue);
    const objects = _.map(args, (arg, idx): Record<string, unknown> =>
        (_.isPlainObject(arg) ? readFields(arg as object) : { [idx === errorIndex ? 'error' : idx]: arg })
    );
    return _.assign({}, ...objects) as Record<string, unknown>;
}

function processLogArgs(args: unknown[]): { message: unknown, metadata: Record<string, unknown> } {
    // Join the leading strings to form the message; without them, the first argument is the message
    const strings = _.takeWhile(args, arg => _.isString(arg));
    if(strings.length > 0) {
        return { message: strings.join(' '), metadata: toMetadata(args.slice(strings.length)) };
    }

    // An object or error before its text, as in error({ error }, 'text'), becomes metadata if it brings an error
    // and if nothing is lost: no key twice, no key that replaces a part of the line, no toJSON() of its own, and no
    // placeholder into which Winston would format the metadata
    const [first, ...rest] = args;
    if(_.isString(rest[0]) && (isErrorValue(first) || _.isPlainObject(first)) && toPlain(args).hasError) {
        const { message, metadata } = processLogArgs(rest);
        const own = toMetadata([first]);
        const ownKeys = _.keys(own);
        const usedKeys = ['level', 'message', 'timestamp', 'toJSON', ..._.keys(metadata)];
        if(!_.some(ownKeys, key => _.includes(usedKeys, key)) && !/%[scdjifoO%]/.test(message as string)) {
            return { message, metadata: { ...own, ...metadata } };
        }
    }
    return { message: first, metadata: toMetadata(rest) };
}

/**
 * Extended Winston logger with console interception and Express middleware support.
 *
 * @example
 * ```typescript
 * import { logger } from '@hughescr/logger';
 *
 * logger.info('Hello', 'world');           // Multiple args joined
 * logger.info('User logged in', { userId: 123 });  // With metadata
 * logger.error('Failed', new Error('oops'));       // Failed {"error":{"name":"Error"}}
 * logger.error({ error, userId: 123 }, 'Failed');  // The object can also come first
 *
 * // Console interception
 * logger.interceptConsole();  // Redirects console.log etc to Winston
 * console.log('Now goes to Winston');
 * logger.restoreConsole();    // Restore original console
 * ```
 *
 * @remarks
 * For PII redaction, consider using @niveus/winston-utils
 */
const logger: Logger = _.create(baseLogger);
_.forEach(['info', 'warn', 'error', 'debug'] as const, (method) => {
    const originalMethod = baseLogger[method].bind(baseLogger);
    logger[method] = function(...args: unknown[]): winston.Logger {
        const { message, metadata } = processLogArgs(args);
        originalMethod(protect(message), metadata);
        return logger;
    };
});

/**
 * In the strict form, describe an error that is itself a log entry. Winston copies the message and the stack
 * of a bare error into the text or the entry, where {@link protectEntry} can no longer recognise them.
 */
function protectBareError(value: unknown): unknown {
    return trustedErrorClasses && isErrorValue(value)
        ? { level: (value as Error & { level?: unknown }).level, ...protect(value) as object }
        : value;
}

type UntypedMethod = (this: unknown, ...args: unknown[]) => unknown;
const { log, write, child } = baseLogger as unknown as Record<'log' | 'write' | 'child', UntypedMethod>;
const protectedMethods: Record<'log' | 'write' | 'child', UntypedMethod> = {
    log(...args) { // an entry, or a level, a message and metadata
        return log.apply(this, trustedErrorClasses
            ? _.map(args, (arg, idx) => {
                if(idx > 1) {
                    return isErrorValue(arg) ? { error: arg } : arg;
                }
                return idx === 1 ? protect(arg) : protectBareError(arg);
            })
            : args);
    },
    write(entry, ...rest) {
        return write.call(this, protectBareError(entry), ...rest);
    },
    child(...args) {
        const winstonChild = child.apply(this, args) as winston.Logger;
        // Not _.create(): it cannot replace the read-only write() of Winston's child
        return Object.create(winstonChild, {
            write: { value: (entry: unknown, ...rest: []) => winstonChild.write(protectBareError(entry), ...rest) },
        }) as winston.Logger;
    },
};
_.assign(logger, protectedMethods);

/**
 * Log structured JSON data at info level.
 *
 * @param data - Object to log as structured JSON
 * @returns The logger instance for chaining
 *
 * @example
 * ```typescript
 * logger.json({ event: 'user_login', userId: 123, timestamp: Date.now() });
 * ```
 */
logger.json = function(data: Record<string, unknown>): winston.Logger {
    return logger.log({ ...readFields(protectBareError(data) as object), level: 'info', message: '' });
};

morgan.token('timestamp', LUXON_FORMAT_NOW);
morgan.token('route',     (req: http.IncomingMessage) => _.get(req as ExpressRequest, 'route.path', '***'));
morgan.token('user',      (req: http.IncomingMessage) => _.get(req as ExpressRequest, 'user._id')); // defaults to '-' even if you specify ''

/** The color of a status; a response without a status yet is green. */
function statusColor(status: number | undefined): number {
    if(status === undefined || status < 300) {
        return ANSI.codes.GREEN;
    }
    if(status < 400) {
        return ANSI.codes.CYAN;
    }
    return status < 500 ? ANSI.codes.YELLOW : ANSI.codes.RED;
}

morgan.format('mydev', function myDevFormatLine(
    tokens: morgan.TokenIndexer<http.IncomingMessage, http.ServerResponse>,
    req: http.IncomingMessage,
    res: http.ServerResponse
): string {
    const expressRes = res as ExpressResponse;
    const color = statusColor(expressRes._header ? res.statusCode : undefined);

    // Build up format string for Morgan
    interface FormatLineWithCache {
        (tokens: morgan.TokenIndexer<http.IncomingMessage, http.ServerResponse>, req: http.IncomingMessage, res: http.ServerResponse): string
        [key: string]: morgan.FormatFn<http.IncomingMessage, http.ServerResponse> | undefined
    }
    const cachedFormatter = myDevFormatLine as FormatLineWithCache;
    let fn: morgan.FormatFn<http.IncomingMessage, http.ServerResponse> | undefined = cachedFormatter[`colorFormatter${color}`]; // Cache the format lines so we don't have to keep recompiling
    fn ??= cachedFormatter[`colorFormatter${color}`] = morgan.compile(`[:timestamp] ${ANSI.GRAY}:method :url :route \u001B[${color}m:status ${ANSI.GRAY}:response-time[5]ms :referrer ${ANSI.RESET}[:remote-addr] ~:user~`);

    // Stryker disable next-line StringLiteral: Defensive fallback that cannot be triggered in normal operation
    return fn(tokens, req, res) ?? '[FORMAT_ERROR]';
});

const replacement_console: Record<string, (...args: unknown[]) => void> = {};
interface LogMetadata {
    source?:       string
    stacktrace?:   string
    [key: string]: unknown
}

_.forEach(['log', 'info', 'warn', 'error'], (f) => {
    replacement_console[f] = function hideMe(...args: unknown[]) {
        const argsArray = Array.prototype.slice.call(args) as unknown[];
        const lastArg: unknown = _.last(argsArray);

        // Stryker disable next-line LogicalOperator: Mutation to || is semantically equivalent since _.isPlainObject(falsy) is always false
        const hasExistingSource = lastArg && _.isPlainObject(lastArg) && (lastArg as LogMetadata).source !== undefined;
        if(!hasExistingSource) {
            argsArray.push({ source: 'console' });
        }

        const lastArgTyped = _.last(argsArray) as LogMetadata;

        if(f === 'error' && !lastArgTyped.stacktrace) {
            const stackTrace = { name: 'Stacktrace' } as { name: string, stack?: string };
            Error.captureStackTrace(stackTrace, hideMe);

            lastArgTyped.stacktrace = stackTrace.stack;
        }

        const methodName = f === 'log' ? 'info' : f as 'info' | 'warn' | 'error';
        return logger[methodName](...argsArray);
    };
});
replacement_console.dir = function(obj: unknown, options?: unknown) {
    logger.info(inspect(protect(obj), options as InspectOptions), { source: 'console' });
};

logger.restoreConsole = function(): void {
    // Stryker disable next-line ConditionalExpression: Guard is defensive; _.assign handles null gracefully but check improves clarity
    if(orig_console) {
        _.assign(console, orig_console);
    }
};

logger.interceptConsole = function(): void {
    if(!orig_console) {
        orig_console = {};
        _.forEach(['log', 'info', 'warn', 'error', 'dir'], (f) => {
            // reason: f is always one of the five string literals above; Record lookup is guaranteed non-undefined
            orig_console![f] = (console as unknown as Record<string, (...args: unknown[]) => void>)[f]!;
        });
    }
    _.assign(console, replacement_console);
};

logger.morganStream = new Writable({
    write(chunk, _encoding, callback) {
        try {
            const message = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
            logger.log({ level: noprefix, message });
            // eslint-disable-next-line typescript/no-confusing-void-expression -- node/callback-return requires the return
            return callback();
        } catch (error) {
            // eslint-disable-next-line typescript/no-confusing-void-expression -- node/callback-return requires the return
            return callback(_.isError(error) ? error : new Error(String(error)));
        }
    }
});

/**
 * Express middleware for HTTP request logging using Morgan.
 *
 * @example
 * ```typescript
 * import express from 'express';
 * import { middleware } from '@hughescr/logger';
 *
 * const app = express();
 * app.use(middleware);
 * ```
 *
 * @remarks
 * Uses custom 'mydev' format with colorized status codes and timestamps.
 */
// Stryker disable next-line ObjectLiteral: By default morgan will hook up to a stream that does the same thing
export const middleware = morgan('mydev', { stream: logger.morganStream });

/**
 * Check if error level logging is enabled.
 * @returns true if error level is enabled
 */
export const isErrorEnabled = (): boolean => logger.isErrorEnabled();

/**
 * Check if warn level logging is enabled.
 * @returns true if warn level is enabled
 */
export const isWarnEnabled = (): boolean => logger.isWarnEnabled();

/**
 * Check if info level logging is enabled.
 * @returns true if info level is enabled
 */
export const isInfoEnabled = (): boolean => logger.isInfoEnabled();

/**
 * Check if debug level logging is enabled.
 * @returns true if debug level is enabled
 */
export const isDebugEnabled = (): boolean => logger.isDebugEnabled();

/**
 * Check if a specific log level is enabled.
 * @param level - The log level to check
 * @returns true if the specified level is enabled
 */
export const isLevelEnabled = (level: string): boolean => logger.isLevelEnabled(level);

export { logger, noprefix };
export type { Logger, FlexibleLogMethod };
