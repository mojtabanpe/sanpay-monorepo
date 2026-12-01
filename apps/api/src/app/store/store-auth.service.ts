import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import { maskPhone, normalizeMobile } from './store-password.service';

/** توکن پنل فروشگاه — با `role` از توکن کارمند تفکیک می‌شود */
export interface StoreJwtPayload {
  sub: string;
  username: string;
  role: 'store';
  /** افزوده‌شده توسط jsonwebtoken */
  iat?: number;
}

@Injectable()
export class StoreAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  async login(username: string, password: string) {
    const normalizedUsername = username.trim().toLowerCase();
    const store = await this.prisma.store.findUnique({
      where: { username: normalizedUsername },
    });
    if (!store || !store.isActive) {
      throw new UnauthorizedException('نام کاربری یا رمز عبور نادرست است');
    }

    const passwordOk = await bcrypt.compare(password, store.passwordHash);
    if (!passwordOk) {
      throw new UnauthorizedException('نام کاربری یا رمز عبور نادرست است');
    }

    return {
      accessToken: await this.issueToken(store),
      store: this.toProfile(store),
    };
  }

  issueToken(store: { id: string; username: string }): Promise<string> {
    const payload: StoreJwtPayload = {
      sub: store.id,
      username: store.username,
      role: 'store',
    };
    return this.jwt.signAsync(payload);
  }

  /** پس از تغییر رمز: توکن‌های قبلی باطل شده‌اند، این دستگاه توکن تازه می‌گیرد */
  async session(storeId: string) {
    const store = await this.prisma.store.findUnique({
      where: { id: storeId },
    });
    if (!store || !store.isActive) {
      throw new UnauthorizedException();
    }
    return {
      accessToken: await this.issueToken(store),
      store: this.toProfile(store),
    };
  }

  async profile(storeId: string) {
    const store = await this.prisma.store.findUnique({
      where: { id: storeId },
    });
    if (!store || !store.isActive) {
      throw new UnauthorizedException();
    }
    return this.toProfile(store);
  }

  private toProfile(store: {
    id: string;
    name: string;
    code: string;
    category: string | null;
    phone: string | null;
    city: string | null;
    address: string | null;
    logoUrl: string | null;
    latitude: { toString(): string } | null;
    longitude: { toString(): string } | null;
    passwordChangedAt: Date | null;
  }) {
    const mobile = normalizeMobile(store.phone);
    return {
      id: store.id,
      name: store.name,
      /** کدی که در QR صندوق چاپ می‌شود */
      code: store.code,
      category: store.category,
      phone: store.phone,
      city: store.city,
      address: store.address,
      logoUrl: store.logoUrl,
      latitude: store.latitude === null ? null : Number(store.latitude),
      longitude: store.longitude === null ? null : Number(store.longitude),
      passwordChanged: store.passwordChangedAt !== null,
      otpPhone: mobile ? maskPhone(mobile) : null,
    };
  }
}
