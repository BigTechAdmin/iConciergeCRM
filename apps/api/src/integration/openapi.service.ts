import { Injectable } from '@nestjs/common';
import { DiscoveryService, Reflector } from '@nestjs/core';
import { PATH_METADATA, METHOD_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { IS_PUBLIC, PERMISSION, PERM_MODULE, PERM_SCOPE } from '../auth/auth.decorators';
import { APP_BUILD } from '../version';

/**
 * THE PUBLISHED API CONTRACT (WP17.09, WP17.12).
 *
 * Generated from the API's own routes at run time, so it cannot fall behind
 * the code: every staff route the server answers is in it, with its method,
 * its path parameters, the query parameters it reads, whether it takes a
 * body, and the permission it requires (the same rule AuthGuard applies).
 * The resident portal and the public routes are left out: they are a
 * different audience with a different sign-in, not part of the integration
 * contract. Pagination and throughput limits are stated in the description
 * and on each integration client.
 */
const METHODS = ['get', 'post', 'put', 'delete', 'patch', 'all', 'options', 'head'];
/* Nest's RouteParamtypes: BODY 3, QUERY 4, PARAM 5, HEADERS 6. */
const PT = { BODY: 3, QUERY: 4, PARAM: 5 };

@Injectable()
export class OpenApiService {
  private cached: any = null;
  constructor(private readonly discovery: DiscoveryService, private readonly reflector: Reflector) {}

  document() {
    if (this.cached) return this.cached;
    const paths: Record<string, any> = {};
    const tags = new Set<string>();
    for (const w of this.discovery.getControllers()) {
      const cls: any = w.metatype;
      if (!cls || !w.instance) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, cls) ?? '').replace(/^\/+|\/+$/g, '');
      if (!base.startsWith('api')) continue;
      if (/^api\/(portal|public|resident)(\/|$)/.test(base)) continue;
      const classPublic = this.reflector.get<boolean>(IS_PUBLIC, cls);
      const mod = this.reflector.get<string>(PERM_MODULE, cls);
      const scope = this.reflector.get<string>(PERM_SCOPE, cls);
      const proto = Object.getPrototypeOf(w.instance);
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor') continue;
        const fn = proto[name];
        if (typeof fn !== 'function') continue;
        const sub = Reflect.getMetadata(PATH_METADATA, fn);
        const m = Reflect.getMetadata(METHOD_METADATA, fn);
        if (sub === undefined || m === undefined) continue;
        const method = METHODS[m];
        if (!method || method === 'all') continue;
        if (classPublic || this.reflector.get<boolean>(IS_PUBLIC, fn)) {
          // The token endpoint is the one public route an integration needs.
          if (!(base === 'api/integration' && sub === 'token')) continue;
        }
        const raw = `/${[base, String(sub).replace(/^\/+|\/+$/g, '')].filter(Boolean).join('/')}`;
        const oaPath = raw.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
        const explicit = this.reflector.get<string>(PERMISSION, fn) || this.reflector.get<string>(PERMISSION, cls);
        const tier = method === 'delete' ? 'delete' : (method === 'get' || method === 'head' || method === 'options') ? 'view' : 'edit';
        const perm = explicit || (mod ? `${scope || mod}.${tier}` : null);
        const tag = base.split('/')[1] || 'api';
        tags.add(tag);
        const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, cls, name) || {};
        const params: any[] = [];
        let body = false;
        for (const p of [...raw.matchAll(/:([A-Za-z0-9_]+)/g)].map((x) => x[1])) {
          params.push({ name: p, in: 'path', required: true, schema: { type: 'string' } });
        }
        for (const [k, v] of Object.entries<any>(args)) {
          const type = Number(String(k).split(':')[0]);
          if (type === PT.QUERY && v?.data) params.push({ name: v.data, in: 'query', required: false, schema: { type: 'string' } });
          if (type === PT.QUERY && !v?.data) params.push({ name: 'filters', in: 'query', required: false, style: 'form', explode: true, schema: { type: 'object', additionalProperties: { type: 'string' } } });
          if (type === PT.BODY) body = true;
        }
        const op: any = {
          tags: [tag],
          operationId: `${cls.name}_${name}`,
          summary: `${method.toUpperCase()} ${raw}`,
          parameters: params,
          responses: {
            200: { description: 'OK. JSON, unless the path ends in .csv or names a document.' },
            400: { description: 'Refused, with a sentence saying why.' },
            401: { description: 'No token, or the token has expired.' },
            403: { description: perm ? `Needs the permission ${perm}, or the request is outside what the organisation chart allows.` : 'Refused.' },
            429: { description: 'Over the client\'s requests-a-minute limit. Retry after the Retry-After header.' },
          },
        };
        if (perm) op['x-lgerp-permission'] = perm;
        if (mod) op['x-lgerp-module'] = mod;
        if (body) op.requestBody = { required: method !== 'delete', content: { 'application/json': { schema: { type: 'object' } } } };
        if (base === 'api/integration' && sub === 'token') {
          op.security = [];
          op.requestBody = { required: true, content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', required: ['grant_type'], properties: { grant_type: { type: 'string', enum: ['client_credentials'] }, client_id: { type: 'string' }, client_secret: { type: 'string' } } } }, 'application/json': { schema: { type: 'object' } } } };
        }
        paths[oaPath] = paths[oaPath] || {};
        paths[oaPath][method] = op;
      }
    }
    const sorted: Record<string, any> = {};
    for (const k of Object.keys(paths).sort()) sorted[k] = paths[k];
    this.cached = {
      openapi: '3.0.3',
      info: {
        title: 'LGERP API',
        version: APP_BUILD,
        description: [
          'The REST/JSON API behind every LGERP staff screen, for council systems: an integration database, Power BI, in-house tools, and the council\'s own resident portal.',
          '',
          'AUTHENTICATION. Create an integration client under Administration, Integration. Exchange its client id and secret for a bearer token at POST /api/integration/token (OAuth 2.0 client credentials). Send it as "Authorization: Bearer <token>" with "X-Council-Code: <council code>". A token lasts the client\'s token lifetime (60 minutes unless changed).',
          '',
          'PERMISSIONS. A client acts as a service account holding a role. Each operation states the permission it needs (x-lgerp-permission). Reads need <module>.view, writes <module>.edit, deletes <module>.delete, unless a specific permission is named. Approvals are decided by the organisation chart as well as by permission.',
          '',
          'PAGINATION. Registers return at most 500 rows a page. Where an operation reads limit and offset, use them to page; a response that reaches its cap says so. Exports (.csv) are bounded and say so in a final line when they are.',
          '',
          'THROUGHPUT. Each client has a requests-a-minute limit (120 unless changed). Over it, the API answers 429 with a Retry-After header. X-RateLimit-Limit and X-RateLimit-Remaining are sent on every response.',
          '',
          'AUDIT. Every write is recorded in the audit trail under the client\'s service account.',
          '',
          'REPORTING. For bulk reads (Power BI, an integration database), the read-only reporting schema is usually better than paging the API. See Administration, Integration.',
        ].join('\n'),
      },
      servers: [{ url: '/' }],
      security: [{ oauth2: [] }, { bearer: [] }],
      components: {
        securitySchemes: {
          oauth2: { type: 'oauth2', flows: { clientCredentials: { tokenUrl: '/api/integration/token', scopes: {} } } },
          bearer: { type: 'http', scheme: 'bearer' },
          council: { type: 'apiKey', in: 'header', name: 'X-Council-Code' },
        },
      },
      tags: [...tags].sort().map((t) => ({ name: t })),
      paths: sorted,
    };
    return this.cached;
  }
}
