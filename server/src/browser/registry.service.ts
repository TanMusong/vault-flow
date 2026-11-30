import { Injectable } from '@nestjs/common';
import { getAllSites, getSite, removeProvider, getProviderIconPath, loadProvider } from './registry';

@Injectable()
export class RegistryService {
  getAllSites = getAllSites;
  getSite = getSite;
  removeProvider = removeProvider;
  getProviderIconPath = getProviderIconPath;
  reloadProvider = loadProvider;
}
