import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { IdleSessionService } from './core/idle-session.service';
import { SplashScreenComponent } from './core/splash-screen/splash-screen';

@Component({
  imports: [RouterOutlet, SplashScreenComponent],
  selector: 'app-root',
  template: '<app-splash-screen /><router-outlet />',
})
export class App {
  constructor() {
    inject(IdleSessionService);
  }
}
