"""One independent process: daily retention only."""
from apscheduler.schedulers.blocking import BlockingScheduler
from app.config import TIMEZONE
from app.db import init_db
from app.services.cleanup import run_cleanup

def main():
    init_db()
    scheduler=BlockingScheduler(timezone=TIMEZONE)
    scheduler.add_job(run_cleanup,'cron',hour=3,minute=15,id='retention',max_instances=1,coalesce=True)
    scheduler.start()
if __name__=='__main__':main()
