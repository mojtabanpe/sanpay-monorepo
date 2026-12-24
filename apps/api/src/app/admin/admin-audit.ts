import {
  BadRequestException,
  CallHandler,
  Controller,
  ExecutionContext,
  Get,
  Header,
  Injectable,
  NestInterceptor,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Observable, concatMap } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { auditScope, auditContext } from '../prisma/audit';
import { AdminJwtGuard, AdminRequest } from './admin-jwt.guard';
import { Roles } from './roles.decorator';
import { Prisma } from '../../generated/prisma/client';

@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  constructor(private readonly db: PrismaService) {}
  intercept(context: ExecutionContext, next: CallHandler) {
    const req = context.switchToHttp().getRequest<AdminRequest>();
    if (
      !req.admin ||
      req.auditName === undefined ||
      !['POST', 'PATCH', 'DELETE', 'PUT'].includes(req.method)
    )
      return next.handle();
    const action = context.getHandler().name;
    const actor = auditContext(
      { id: req.admin.sub, name: req.auditName, role: req.admin.scope },
      action,
      req,
    );
    return new Observable((subscriber) =>
      auditScope.run(actor, () =>
        next
          .handle()
          .pipe(
            concatMap(async (result) => {
              // Successful external actions and previews have no business row to trigger on.
              const event: Record<string, string> = {
                testSms: 'TestSms',
                preview: 'SettlementPreview',
                previewMany: 'SettlementPreview',
                inquirePayment: 'PaymentInquiry',
                inquireRefund: 'RefundInquiry',
              };
              const entityType = event[action];
              if (entityType && result?.ok !== false && !result?.error) {
                await this.db.adminAuditLog.create({
                  data: {
                    ...actor,
                    actorName: /^[آ-ی‌ a-zA-Z]{1,80}$/.test(actor.actorName)
                      ? actor.actorName
                      : 'محفوظ',
                    operation: 'CREATE',
                    entityType,
                    entityId: req.params['id'] || actor.requestId,
                    entityLabel:
                      action === 'testSms'
                        ? 'پیامک آزمایشی'
                        : entityType === 'SettlementPreview'
                          ? 'پیش‌نمایش تسویه'
                          : 'استعلام بانکی',
                  },
                });
              }
              return result;
            }),
          )
          .subscribe(subscriber),
      ),
    );
  }
}

@Controller('admin/audit-logs')
@UseGuards(AdminJwtGuard)
@Roles('SUPER_ADMIN')
export class AdminAuditController {
  constructor(private readonly db: PrismaService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Query() q: Record<string, string>) {
    const page = Number(q.page ?? 1),
      pageSize = Number(q.pageSize ?? 25);
    const from = q.from ? new Date(q.from) : undefined,
      to = q.to ? new Date(q.to) : undefined;
    if (
      Object.values(q).some((v) => typeof v !== 'string' || v.length > 150) ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 1000000 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      (from && isNaN(+from)) ||
      (to && isNaN(+to)) ||
      (from && to && from > to) ||
      (q.operation && !['CREATE', 'UPDATE', 'DELETE'].includes(q.operation))
    )
      throw new BadRequestException('فیلتر نامعتبر است');
    const contains = (s: string) => ({
      contains: s.trim().replace(/[\\%_]/g, '\\$&'),
      mode: 'insensitive' as const,
    });
    const where: Prisma.AdminAuditLogWhereInput = {
      operation: q.operation || undefined,
      entityType: q.entityType || undefined,
      createdAt: { gte: from, lte: to },
      AND: [
        ...(q.actor
          ? [
              {
                OR: [
                  { actorAdminId: q.actor },
                  { actorName: contains(q.actor) },
                ],
              },
            ]
          : []),
        ...(q.q
          ? [
              {
                OR: [
                  'actorName',
                  'entityId',
                  'entityLabel',
                  'requestId',
                  'entityType',
                  'action',
                ].map((key) => ({ [key]: contains(q.q) })),
              },
            ]
          : []),
      ],
    };
    const [items, total] = await this.db.$transaction(
      [
        this.db.adminAuditLog.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.db.adminAuditLog.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { items, total, page, pageSize };
  }
}
