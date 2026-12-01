import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TravelerBook } from '@sanpay/applets/tourism';
import { HlmButtonImports } from '@sanpay/ui/button';

@Component({
  selector: 'profile-travelers',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, HlmButtonImports, TravelerBook],
  templateUrl: './travelers.html',
})
export class TravelersPage {}
