import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig, monitor } from './app/app.config';
import { App } from './app/app';

if (!document.documentElement.dataset['installedLaunch']) {
  bootstrapApplication(App, appConfig).catch((err) => monitor.handleError(err));
}
