import { Injectable } from '@nestjs/common';
import { isRunning, runTask, addTask, verifyTask, deleteTask, updateTaskConfig, getQrcode, cancelQrcode, applyLoginCookies, loginTask, cleanupIfUncreated, getRunningCount, getTaskProgress } from './runner';

@Injectable()
export class RunnerService {
  isRunning = isRunning;
  runTask = runTask;
  addTask = addTask;
  verifyTask = verifyTask;
  deleteTask = deleteTask;
  updateTaskConfig = updateTaskConfig;
  getQrcode = getQrcode;
  cancelQrcode = cancelQrcode;
  applyLoginCookies = applyLoginCookies;
  loginTask = loginTask;
  cleanupIfUncreated = cleanupIfUncreated;
  getRunningCount = getRunningCount;
  getTaskProgress = getTaskProgress;
}
