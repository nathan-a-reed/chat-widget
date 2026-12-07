import { App } from 'aws-cdk-lib';
import { addChatWidget } from '../lib/chat-widget-app.ts';
import { loadConfig } from '../lib/config.ts';

const app = new App();
addChatWidget(app, loadConfig(process.env));
