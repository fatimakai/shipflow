import {
  FILE_MAINTENANCE_INTERVAL_MS,
  FILE_RECONCILIATION_INTERVAL_MS,
} from './file.constants';
import { FileMaintenanceService } from './file-maintenance.service';

describe('FileMaintenanceService bootstrap', () => {
  const prisma = {};
  const storage = {};
  const malwareScanner = {};
  let service: FileMaintenanceService;
  let maintain: jest.SpyInstance;
  let reconcileOrphans: jest.SpyInstance;

  function createService(profile: 'standard' | 'public-demo') {
    const config = { getOrThrow: jest.fn().mockReturnValue(profile) };
    service = new FileMaintenanceService(
      prisma as never,
      storage as never,
      malwareScanner as never,
      config as never,
    );
    maintain = jest.spyOn(service, 'maintain').mockResolvedValue();
    reconcileOrphans = jest
      .spyOn(service, 'reconcileOrphans')
      .mockResolvedValue(0);
    return config;
  }

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('does not touch the database or start timers in the public demo', async () => {
    const config = createService('public-demo');

    await service.onApplicationBootstrap();
    jest.advanceTimersByTime(FILE_RECONCILIATION_INTERVAL_MS + 1);

    expect(config.getOrThrow).toHaveBeenCalledWith('DEPLOYMENT_PROFILE');
    expect(maintain).not.toHaveBeenCalled();
    expect(reconcileOrphans).not.toHaveBeenCalled();
  });

  it('runs maintenance immediately and on both timers otherwise', async () => {
    createService('standard');

    await service.onApplicationBootstrap();
    expect(maintain).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(FILE_MAINTENANCE_INTERVAL_MS);
    expect(maintain).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(FILE_RECONCILIATION_INTERVAL_MS);
    expect(reconcileOrphans).toHaveBeenCalledTimes(1);
  });
});
