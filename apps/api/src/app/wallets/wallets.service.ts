import { Injectable } from '@nestjs/common';
import {
  PERSONAL_WALLET_EXPIRY,
  PERSONAL_WALLET_LABEL,
  WELFARE_DEFINITION,
  personalWithBalance,
} from '../upg/personal-wallet';
import { PrismaService } from '../prisma/prisma.service';

export interface WalletView {
  id: string;
  name: string;
  kind: string;
  icon: string | null;
  imageUrl: string | null;
  /** سقف اعتبار (ریال) */
  cap: number;
  /** ماندهٔ اعتبار (ریال) */
  remaining: number;
  expiresAt: string;
  stores: string[];
}

@Injectable()
export class WalletsService {
  constructor(private readonly prisma: PrismaService) {}

  /** کیف‌پول‌های فعال کارمند به‌همراه فروشگاه‌های قابل استفاده */
  async forEmployee(employeeId: string): Promise<WalletView[]> {
    const [allocations, personal] = await Promise.all([
      this.welfare(employeeId),
      personalWithBalance(this.prisma, employeeId),
    ]);
    const welfare = allocations.map((allocation) => ({
      id: allocation.id,
      name: allocation.definition.name,
      kind: allocation.definition.kind,
      icon: allocation.definition.icon,
      imageUrl: allocation.definition.imageUrl,
      cap: Number(allocation.cap),
      remaining: Number(allocation.cap - allocation.spent),
      expiresAt: allocation.expiresAt.toISOString(),
      stores: allocation.definition.stores
        .filter((link) => link.store.isActive)
        .map((link) => link.store.name),
    }));
    if (!personal) return welfare;
    // کیف شخصی با ماندهٔ مثبت همیشه اول؛ با ماندهٔ صفر اصلاً دیده نمی‌شود
    const remaining = Number(personal.cap - personal.spent);
    return [
      {
        id: personal.id,
        name: PERSONAL_WALLET_LABEL,
        kind: 'PERSONAL',
        icon: 'card',
        imageUrl: null,
        cap: remaining,
        remaining,
        expiresAt: PERSONAL_WALLET_EXPIRY.toISOString(),
        stores: [],
      },
      ...welfare,
    ];
  }

  private welfare(employeeId: string) {
    return this.prisma.walletAllocation.findMany({
      where: {
        employeeId,
        isActive: true,
        definition: { ...WELFARE_DEFINITION, isActive: true },
      },
      include: {
        definition: {
          include: { stores: { include: { store: true } } },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
  }
}
